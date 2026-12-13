/** Callbacks owned by the conversation that opened this same-origin editor. */
export interface WorkflowCanvasFrame extends HTMLIFrameElement {
  proposeChange: (instruction: string, context?: File) => Promise<void>;
  workflowSaved: (id: string) => void;
}
