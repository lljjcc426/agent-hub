import { useEffect, useState } from 'react';
import { command } from '../../live/api';
import { SettingsButton, SettingsNotice, SettingsRow, SettingsSection } from './SettingsControls';
import { useSettingsAction, useSettingsResource } from './settings-data';

type DesktopAccess = {
  state: 'ready' | 'missing' | 'preparing' | 'unavailable' | 'permission_required';
  accessibility?: boolean;
  screenRecording?: boolean;
};
const path = '/api/browser/desktop-access';
const label = (allowed?: boolean) => allowed === undefined ? '无法确认' : allowed ? '已允许' : '未允许';

export function DesktopAccessSettings() {
  const { value, error, refreshing, reload } = useSettingsResource<DesktopAccess>(path);
  const action = useSettingsAction();
  const [until, setUntil] = useState(0);
  const ready = value?.state === 'ready';
  const unavailable = value?.state === 'unavailable';
  useEffect(() => {
    if (ready || unavailable || error || refreshing || until <= Date.now()) return;
    const timer = window.setTimeout(reload, 2000);
    return () => window.clearTimeout(timer);
  }, [ready, unavailable, error, refreshing, until, reload]);
  const guide = () => action.run(async () => {
    await command(path, {});
    setUntil(Date.now() + 180_000);
    reload();
  });
  return <SettingsSection title="桌面控制" actions={
    <SettingsButton disabled={refreshing || action.busy} onClick={reload}>重新检查</SettingsButton>
  }>
    <SettingsNotice loading={!value && !error} error={error || action.error} />
    {value && <SettingsRow title="Cua Driver" description={unavailable ? '仅可在本机桌面会话中设置' :
      ready ? '桌面驱动已就绪，操作仍遵循审批策略' : value.state === 'preparing' ? '正在准备驱动' :
      '授权向导会按需安装驱动并验证桌面访问，验证时可能会截屏。'}>
      {!ready && !unavailable && <SettingsButton disabled={action.busy || value.state === 'preparing'} onClick={guide}>启动授权向导</SettingsButton>}
    </SettingsRow>}
    {(value?.state === 'permission_required' || value?.accessibility !== undefined) && <>
      <SettingsRow title="辅助功能" description={label(value.accessibility)} />
      <SettingsRow title="屏幕录制" description={label(value.screenRecording)} />
    </>}
  </SettingsSection>;
}
