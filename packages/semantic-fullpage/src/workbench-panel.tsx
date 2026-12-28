import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { HostObservable, InjectFace, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useState, useSyncExternalStore } from 'react';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import type { ChangeSelection, KnowledgeObjectKind } from '../../semantic-plugin/src/review-api.ts';
import type { AskAboutObject } from './assistant-object-context.ts';
import { AssistantObjectActions } from './ask-assistant.tsx';
import { AssetDirectory } from './asset-directory.tsx';
import { datasetLabels, isDatasetId, type DatasetId } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationPane } from './evaluation.tsx';
import { EvaluationEnvironments } from './evaluation-environments.tsx';
import { EvaluationReplay, replaySlot, type OpenEvaluationReplay } from './evaluation-replay.tsx';
import { ChangeList } from './changes.tsx';
import { KnowledgeObjectDirectory } from './knowledge-object-directory.tsx';
import { ManagedSkillsPane } from './managed-skills.tsx';
import { SQLiteSourcesPane } from './sqlite-sources.tsx';

const objectTabs = { field: '字段', metric: '指标', domain: '领域知识' };
const tabs = { assets: '资产', ...objectTabs, changes: '变更', skills: '技能', sqlite: '数据源', evaluation: '评测' };
type Tab = keyof typeof tabs;
export const workbenchPanelId = 'semantic-workbench' as MainPanelId;

export type WorkbenchControls = {
  environment: HostObservable<'formal' | DatasetId | 'unknown'>;
  startProposal: () => void;
  openConversation: () => void;
  openSourceSession: (id: string) => boolean;
  openEvaluationReplay: OpenEvaluationReplay;
  askAboutObject: AskAboutObject;
};

export function WorkbenchPanel({ environment, startProposal, openConversation, openSourceSession, openEvaluationReplay, askAboutObject,
  usePanelInfo, SessionProvider, renderSlot }: PropsRuntime<'main'> & InjectFace<WorkbenchControls> & PropsRenderSlots<typeof replaySlot>) {
  const [savedTab, saveTab] = useSelection('tab');
  const mode = useSyncExternalStore(environment.subscribe, environment.getSnapshot);
  const tab: Tab = Object.hasOwn(tabs, savedTab) && (savedTab !== 'evaluation' || mode !== 'unknown') ? savedTab as Tab : 'assets';
  const [visited, setVisited] = useState(() => new Set<Tab>([tab]));
  const [asset, selectAsset] = useSelection('asset');
  const [assetRevision, setAssetRevision] = useState(0);
  const [assetRequest, requestAssetInspector] = useState(0);
  const [objectRevision, setObjectRevision] = useState(0);
  const [change, selectChange] = useSelection('change');
  const [type, setType] = useSelection('change-type', 'all');
  const [status, setStatus] = useSelection('change-status', 'all');
  const active = usePanelInfo(({ activePanelId }) => activePanelId === workbenchPanelId);

  function pick(next: Tab) {
    saveTab(next);
    setVisited((previous) => previous.has(next) ? previous : new Set([...previous, next]));
  }

  function openChange(selection: ChangeSelection, kind: KnowledgeObjectKind | 'asset' = 'asset') {
    selectChange(selection);
    setType(kind);
    setStatus('all');
    saveTab('changes');
    setVisited((previous) => new Set([...previous, 'changes']));
  }
  const openAsset = (id: string) => {
    selectAsset(id);
    requestAssetInspector((request) => request + 1);
    pick('assets');
  };

  return <AssistantObjectActions activePage={active ? tab : undefined} insert={askAboutObject}><div className="sw-workbench">
    <nav className="sw-business-nav" aria-label="语义工作台导航">
      <p className="sw-business-label">业务</p>
      {(Object.entries(tabs) as [Tab, string][]).filter(([key]) => key !== 'evaluation' || mode !== 'unknown').map(([key, label]) =>
        <button type="button" key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => pick(key)}>
          {label}
        </button>)}
    </nav>
    <div className="sw-panes">
      {visited.has('assets') && <div className="sw-pane" hidden={tab !== 'assets'}>
        <AssetDirectory selected={asset} onSelect={selectAsset} revision={assetRevision} inspectorRequest={assetRequest}
          onOpenConversation={startProposal} onOpenReview={openChange} />
      </div>}
      {(Object.keys(objectTabs) as KnowledgeObjectKind[]).filter((kind) => visited.has(kind)).map((kind) =>
        <div key={kind} className="sw-pane" hidden={tab !== kind}>
          <ObjectPane kind={kind} selectedTab={active && tab === kind} revision={objectRevision} onOpenChange={openChange}
            onOpenConversation={startProposal} onOpenAsset={openAsset} />
        </div>)}
      {visited.has('skills') && <div className="sw-pane" hidden={tab !== 'skills'}><ManagedSkillsPane /></div>}
      {visited.has('sqlite') && <div className="sw-pane" hidden={tab !== 'sqlite'}><SQLiteSourcesPane dataset={isDatasetId(mode) ? datasetLabels[mode] : undefined} /></div>}
      {mode === 'formal' && tab === 'evaluation' && <div className="sw-pane">
        <EvaluationEnvironments active={active} />
      </div>}
      {isDatasetId(mode) && (visited.has('evaluation') || tab === 'evaluation') && <div className="sw-pane" hidden={tab !== 'evaluation'}>
        <EvaluationPane dataset={mode} active={active && tab === 'evaluation'} renderReplay={(id, onClose, onRejected) =>
          <EvaluationReplay id={id} onRejected={onRejected} openReplay={openEvaluationReplay} onClose={onClose}
            SessionProvider={SessionProvider} renderSlot={renderSlot} />} />
      </div>}
      {visited.has('changes') && <div className="sw-pane" hidden={tab !== 'changes'}>
        <ChangeList active={active && tab === 'changes'} selected={change} onSelect={selectChange}
          type={type} setType={setType} status={status} setStatus={setStatus} onOpenConversation={openConversation}
          onOpenSourceSession={openSourceSession} onOpenAsset={openAsset}
          onAssetSettled={() => { setAssetRevision((revision) => revision + 1); setObjectRevision((revision) => revision + 1); }}
          onObjectSettled={() => setObjectRevision((revision) => revision + 1)} />
      </div>}
    </div>
  </div></AssistantObjectActions>;
}

function ObjectPane({ kind, selectedTab, ...props }: {
  kind: KnowledgeObjectKind; selectedTab: boolean; revision: number;
  onOpenChange: (selection: ChangeSelection, kind: KnowledgeObjectKind) => void;
  onOpenConversation: () => void; onOpenAsset: (id: string) => void;
}) {
  const [selected, select] = useSelection(`knowledge:${kind}`);
  return <KnowledgeObjectDirectory kind={kind} active={selectedTab} selected={selected} onSelect={select} {...props} />;
}
