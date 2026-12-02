import type { ModelManifest, ModelManifestField, ModelManifestGroup } from './model-manifest.ts';

const arrayItem = Symbol('array item');
const arrayIndex = /^(0|[1-9][0-9]*)$/u;

export function parseJsonPointer(pointer: string): string[] | undefined {
  if (pointer === '') return [];
  if (!pointer.startsWith('/') || /~(?![01])/u.test(pointer)) return undefined;
  return pointer.slice(1).split('/').map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function formatJsonPointer(segments: readonly string[]): string {
  return segments.map((segment) => '/' + segment.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

function templateSegments(path: string): (string | typeof arrayItem)[] {
  return path.split('.').flatMap((segment) => {
    const name = segment.replace(/(?:\[\])+$/u, '');
    return [name, ...Array<typeof arrayItem>((segment.length - name.length) / 2).fill(arrayItem)];
  });
}

interface ModelPathMatch {
  group: ModelManifestGroup;
  field: ModelManifestField;
}

export function createModelPathResolver(manifest: ModelManifest): (path: string) => ModelPathMatch | undefined {
  const fields = manifest.groups.flatMap((group) => group.fields.map((field) => {
    const segments = templateSegments(field.path);
    return { match: { group, field }, segments, literalCount: segments.filter((segment) => segment !== arrayItem).length };
  }));
  const bySpecificity = fields.toSorted((a, b) => b.segments.length - a.segments.length || b.literalCount - a.literalCount);

  return (path) => {
    if (!path) return undefined;
    const segments = path.startsWith('/') ? parseJsonPointer(path) : templateSegments(path);
    if (!segments) return undefined;
    return bySpecificity.find((field) => field.segments.length <= segments.length &&
      field.segments.every((segment, index) => {
        const candidate = segments[index];
        return segment === candidate || (segment === arrayItem && typeof candidate === 'string' && arrayIndex.test(candidate));
      }))?.match;
  };
}
