import type { CatalogError, MetricEffectiveDefinition } from "../api-types.ts";
import type { CatalogEntry } from "../catalog/scan.ts";
import type { CatalogRuleDiagnostic } from "../catalog/types.ts";
import { asString } from "../document.ts";
import { buildEntryIndex, findDuplicateEntry } from "../fs/entry-index.ts";
import { isTolerantIdFileName } from "../fs/file-names.ts";
import { assessMetricDependencies, buildMetricDependencyIndex } from "./dependency-graph.ts";
import { metricConditionKeys } from "./condition-comparison.ts";
import { normalizeMetricName, type MetricDocument } from "./metric.ts";

type DependencyIndex = ReturnType<typeof buildMetricDependencyIndex>;

interface DerivationProfile {
  id: string;
  root: string;
  key: string;
}

function deriveProfile(id: string, effective: MetricEffectiveDefinition): DerivationProfile {
  const terms = metricConditionKeys(effective.effective_where.map(({ where }) => where));
  return { id, root: effective.atomic_metric_id, key: JSON.stringify(terms) };
}

function assessCatalog(
  documents: ReadonlyMap<string, MetricDocument>,
  dependencies: DependencyIndex,
  fieldIds: ReadonlySet<string>,
  options?: Parameters<typeof assessMetricDependencies>[3],
) {
  const assessment = assessMetricDependencies(documents, dependencies, fieldIds, options);
  const profiles = new Map<string, DerivationProfile>();
  const families = new Map<string, Map<string, DerivationProfile[]>>();
  for (const [id, effective] of assessment.effective) {
    if (documents.get(id)!.type !== "derived") continue;
    const profile = deriveProfile(id, effective);
    profiles.set(id, profile);
    let family = families.get(profile.root);
    if (!family) {
      family = new Map();
      families.set(profile.root, family);
    }
    const peers = family.get(profile.key);
    if (peers) peers.push(profile);
    else family.set(profile.key, [profile]);
  }

  function peersOf(profile: DerivationProfile): DerivationProfile[] {
    return families.get(profile.root)?.get(profile.key) ?? [];
  }

  const unavailable = new Set<string>();
  for (const byConditions of families.values()) {
    for (const equivalents of byConditions.values()) {
      const published = equivalents.filter(({ id }) => id !== options?.candidateId);
      if (published.length > 1) for (const { id } of published) unavailable.add(id);
    }
  }
  const duplicateDerivations = new Set(unavailable);
  for (const id of unavailable) {
    for (const edge of dependencies.incoming.get(id) ?? []) unavailable.add(edge.from_metric_id);
  }

  function duplicateDependencyIssue(edge: Parameters<typeof assessment.edgeIssue>[0]): CatalogError | undefined {
    if (!unavailable.has(edge.to_metric_id)) return undefined;
    const parent = documents.get(edge.to_metric_id)!;
    return {
      code: "METRIC_DEPENDENCY_INVALID", path: edge.paths[0]!, relatedId: parent.id, relatedName: parent.name,
      message: `被引用指标「${parent.name}」的派生口径或依赖存在重复`,
    };
  }

  function errorsFor(id: string): CatalogError[] {
    const errors = assessment.errorsFor(id);
    for (const edge of dependencies.outgoing.get(id) ?? []) {
      if (assessment.edgeIssue(edge)) continue;
      const issue = duplicateDependencyIssue(edge);
      if (issue) errors.push(...edge.paths.map((path) => ({ ...issue, path })));
    }
    const profile = profiles.get(id);
    if (!profile) return errors;
    for (const peer of peersOf(profile)) {
      if (peer.id === id) continue;
      const relatedName = documents.get(peer.id)!.name;
      errors.push({
        code: "METRIC_DUPLICATE_DERIVATION",
        path: "/parent_metric_ids",
        relatedId: peer.id,
        relatedName,
        message: `与指标「${relatedName}」（${peer.id}）的生效口径完全相同。`,
      });
    }
    return errors;
  }

  return {
    errorsFor,
    isReady: (id: string) => assessment.status(id) === "ready" && !unavailable.has(id),
    effective: assessment.effective,
    duplicateDerivations,
    edgeIssue: (edge: Parameters<typeof assessment.edgeIssue>[0]) => assessment.edgeIssue(edge) ?? duplicateDependencyIssue(edge),
  };
}

export function checkMetricCatalog(entries: CatalogEntry[], fieldIds: ReadonlySet<string>) {
  const byId = buildEntryIndex(entries, (entry) => entry.id);
  const byName = buildEntryIndex(
    entries.filter(({ document }) => asString(document.name).trim()),
    ({ document }) => normalizeMetricName(asString(document.name)),
  );
  const diagnostics: CatalogRuleDiagnostic[] = [];
  const documents = new Map<string, MetricDocument>();
  const readable = new Map<string, { metric: MetricDocument; source: string }>();
  const indexedFiles = new Map<string, string>();
  const schemaValid: { entry: CatalogEntry; metric: MetricDocument }[] = [];

  function report(entry: CatalogEntry, error: CatalogError): void {
    diagnostics.push({ ...error, kind: "metric", source: entry.source });
  }

  for (const entry of entries) {
    const matchingName = isTolerantIdFileName(entry.fileName, entry.id);
    const duplicate = findDuplicateEntry(byId, entry.id, entry.fileName);
    if (!matchingName) {
      report(entry, {
        code: "METRIC_ID_MISMATCH", path: "/id",
        message: "File name must match the metric id",
      });
    }
    if (duplicate) {
      report(entry, {
        code: "METRIC_DUPLICATE_ID", path: "/id", relatedId: duplicate.id,
        message: "Duplicate metric id, also declared in " + duplicate.fileName,
      });
    }
    if (!entry.schemaValid) continue;
    const metric = entry.document as unknown as MetricDocument;
    schemaValid.push({ entry, metric });
    if (!duplicate) readable.set(entry.id, { metric, source: entry.source });
    if (matchingName && !duplicate) {
      documents.set(entry.id, metric);
      indexedFiles.set(entry.id, entry.fileName);
    }
  }

  function nameConflict(metric: MetricDocument, fileName: string | undefined): CatalogError | undefined {
    const duplicate = findDuplicateEntry(byName, normalizeMetricName(metric.name), fileName);
    if (duplicate) {
      return {
        code: "METRIC_DUPLICATE_NAME", path: "/name", relatedId: duplicate.id,
        message: 'Metric name "' + metric.name.trim() + '" already exists in ' + duplicate.fileName,
      };
    }
  }

  const index = buildMetricDependencyIndex(documents.values());
  const assessment = assessCatalog(documents, index, fieldIds, {
    nameConflict: (metric) => nameConflict(metric, indexedFiles.get(metric.id)),
  });
  const usableIds = new Set<string>();
  for (const { entry, metric } of schemaValid) {
    let result = assessment;
    const indexed = indexedFiles.get(entry.id) === entry.fileName;
    if (!indexed) {
      // Diagnose the definition in context while keeping misnamed or duplicate
      // files out of the reference index used by the rest of the catalog.
      const candidate = new Map(documents).set(entry.id, metric);
      result = assessCatalog(candidate, buildMetricDependencyIndex(candidate.values()), fieldIds, {
        candidateId: entry.id,
        nameConflict: (document) => nameConflict(
          document, document.id === entry.id ? entry.fileName : indexedFiles.get(document.id),
        ),
      });
    }
    const errors = result.errorsFor(entry.id);
    for (const error of errors) report(entry, error);
    if (indexed && result.isReady(entry.id) && errors.length === 0) usableIds.add(entry.id);
  }
  return { diagnostics, usableIds, indexedIds: new Set(documents.keys()), documents, readable, index,
    effective: assessment.effective, edgeIssue: assessment.edgeIssue, duplicateDerivations: assessment.duplicateDerivations };
}
