const CHAT_MIN_WIDTH = 460;
export const LEFT_SIDEBAR_MIN_WIDTH = 196;
export const RIGHT_PANEL_MIN_WIDTH = 300;
const DRAWER_GUTTER = 48;

type Layout = {
  viewportWidth: number;
  desktopLeft: boolean;
  desktopRight: boolean;
  rightMaximized: boolean;
  drawer: 'left' | 'right' | null;
  leftWidth: number;
  rightWidth?: number;
};

export function workspaceLayout({ viewportWidth, desktopLeft, desktopRight, rightMaximized, drawer, leftWidth, rightWidth }: Layout) {
  if (viewportWidth < CHAT_MIN_WIDTH + LEFT_SIDEBAR_MIN_WIDTH + RIGHT_PANEL_MIN_WIDTH) {
    const available = Math.max(0, viewportWidth - DRAWER_GUTTER);
    return {
      compact: true,
      leftSidebarOpen: drawer === 'left',
      inspectorOpen: drawer === 'right',
      chatHidden: false,
      effectiveLeftWidth: Math.min(available, 300),
      effectiveRightWidth: Math.min(available, 520),
    };
  }
  const chatHidden = desktopRight && rightMaximized;
  const rightReserved = desktopRight && !chatHidden ? RIGHT_PANEL_MIN_WIDTH : 0;
  const effectiveLeftWidth = Math.min(leftWidth, viewportWidth - CHAT_MIN_WIDTH - rightReserved);
  const chatAreaWidth = viewportWidth - (desktopLeft ? effectiveLeftWidth : 0);
  return {
    compact: false,
    leftSidebarOpen: desktopLeft,
    inspectorOpen: desktopRight,
    chatHidden,
    effectiveLeftWidth,
    effectiveRightWidth: Math.min(rightWidth ?? Math.round(chatAreaWidth / 2), chatAreaWidth - CHAT_MIN_WIDTH),
  };
}
