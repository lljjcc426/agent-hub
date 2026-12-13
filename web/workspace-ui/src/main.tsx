import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './components/preserved/preserved-chat.css';
import type { WorkflowCanvasFrame } from '../../chat/workflows/canvas-frame';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const params = new URLSearchParams(location.search);
const frame = window.frameElement as WorkflowCanvasFrame | null;
const workflow = params.get('workflow');
if (params.get('view') === 'workflow-canvas' && frame && workflow) {
  const Canvas = React.lazy(() => import('../../chat/workflows/FlowsWorkspace'));
  root.render(<main className="bench-pane" style={{height: '100dvh'}}>
    <React.Suspense fallback={<p role="status">正在加载画布…</p>}>
      <Canvas embedded selected={workflow} fresh={params.has('new')} L={(_en, zh) => zh}
        onBuild={(text, file) => frame.proposeChange(text, file)} onSaved={id => frame.workflowSaved(id)} />
    </React.Suspense>
  </main>);
} else root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
