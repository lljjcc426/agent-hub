import { createContext, useContext } from 'react';
import type { useWorkspace } from './useWorkspace';

export const WorkspaceData = createContext<(ReturnType<typeof useWorkspace> & { openSettings: (tab: 'models' | 'connectors') => void }) | null>(null);
export const useWorkspaceData = () => useContext(WorkspaceData);
