import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useState } from 'react';
import { readSelection, useSelection } from '../../semantic-plugin/src/browser-state.ts';
import type { ChangeSelection } from '../../semantic-plugin/src/review-api.ts';
import { AssetDirectory } from './asset-directory.tsx';
import { ChangeList } from './changes.tsx';

// Insert each object directory here when its workflow is available.
const tabs = { assets: '资产', changes: '变更' };
type Tab = keyof typeof tabs;
export const workbenchPanelId = 'semantic-workbench' as MainPanelId;

export type WorkbenchControls = {
  openConversation: () => void;
  openSourceSession: (id: string) => boolean;
};

export function WorkbenchPanel({ openConversation, openSourceSession, usePanelInfo }: PropsRuntime<'main'> & InjectFace<WorkbenchControls>) {
  const [savedTab, saveTab] = useSelection('tab');
  const legacyType = savedTab === 'reviews' ? 'asset' : savedTab === 'metrics' ? 'metric' : 'all';
  const tab: Tab = savedTab === 'changes' || legacyType !== 'all' ? 'changes' : 'assets';
  const [assetVisited, setAssetVisited] = useState(tab === 'assets');
  const [changesVisited, setChangesVisited] = useState(tab === 'changes');
  const [asset, selectAsset] = useSelection('asset');
  const [assetRevision, setAssetRevision] = useState(0);
  const legacyMetric = legacyType === 'metric' && readSelection('proposal:metric');
  const legacyRecord = legacyType === 'asset' ? readSelection('asset-proposal') : legacyMetric ? `metric:${legacyMetric}` : '';
  const [change, selectChange] = useSelection('change', legacyRecord);
  const [type, setType] = useSelection('change-type', legacyType);
  const [status, setStatus] = useSelection('change-status', 'all');
  const active = usePanelInfo(({ activePanelId }) => activePanelId === workbenchPanelId);

  function pick(next: Tab) {
    // Persist the migrated state before replacing a legacy tab name.
    selectChange(change);
    setType(type);
    saveTab(next);
    if (next === 'assets') setAssetVisited(true);
    else setChangesVisited(true);
  }

  function openChange(selection: ChangeSelection) {
    selectChange(selection);
    setType('asset');
    setStatus('all');
    saveTab('changes');
    setChangesVisited(true);
  }

  return <div className="sw-workbench">
    <nav className="sw-business-nav" aria-label="语义工作台导航">
      <p className="sw-business-label">业务</p>
      {(Object.entries(tabs) as [Tab, string][]).map(([key, label]) =>
        <button type="button" key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => pick(key)}>
          {label}
        </button>)}
    </nav>
    <div className="sw-panes">
      {assetVisited && <div className="sw-pane" hidden={tab !== 'assets'}>
        <AssetDirectory selected={asset} onSelect={selectAsset} revision={assetRevision}
          onOpenConversation={openConversation} onOpenReview={openChange} />
      </div>}
      {changesVisited && <div className="sw-pane" hidden={tab !== 'changes'}>
        <ChangeList active={active && tab === 'changes'} selected={change} onSelect={selectChange}
          type={type} setType={setType} status={status} setStatus={setStatus} onOpenConversation={openConversation}
          onOpenSourceSession={openSourceSession} onAssetSettled={() => setAssetRevision((revision) => revision + 1)} />
      </div>}
    </div>
  </div>;
}
