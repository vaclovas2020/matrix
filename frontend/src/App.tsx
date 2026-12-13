import { useEffect } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { canPreview, closeActiveTab, defaultTermKind, newTerminal, openLocal, saveFile, toggleMarkdownPreview, toggleSidebar, toggleTerminal, useApp } from "./store";
import { ActivityBar } from "./components/ActivityBar";
import { Sidebar } from "./components/Sidebar";
import { EditorArea } from "./components/EditorArea";
import { TerminalPanel } from "./components/TerminalPanel";
import { Dialogs, StatusBar, TitleBar, Toast } from "./components/Chrome";

export default function App() {
  const terminalOpen = useApp((s) => s.terminalOpen);
  const terminalPanel = usePanelRef();
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const sidebarPanel = usePanelRef();

  // Keep the collapsible terminal panel in sync with store state.
  useEffect(() => {
    const p = terminalPanel.current;
    if (!p) return;
    if (terminalOpen && p.isCollapsed()) {
      p.expand();
      // First open (no previous size to restore): give it a usable height.
      if (p.getSize().inPixels < 150) p.resize("35%");
    }
    if (!terminalOpen && !p.isCollapsed()) p.collapse();
  }, [terminalOpen, terminalPanel]);

  useEffect(() => {
    const p = sidebarPanel.current;
    if (!p || p.isCollapsed() !== sidebarOpen) return;
    if (sidebarOpen) p.expand();
    else p.collapse();
  }, [sidebarOpen, sidebarPanel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useApp.getState().dialog) return;
      const cmd = e.metaKey && !e.ctrlKey && !e.altKey;
      // Handled here in the capture phase and stopped, so Monaco/xterm never see them.
      const handled = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (cmd && !e.shiftKey && e.key === "s") {
        handled();
        void saveFile();
      } else if (cmd && !e.shiftKey && e.key === "o") {
        handled();
        void openLocal();
      } else if (cmd && !e.shiftKey && e.key === "w") {
        handled();
        closeActiveTab();
      } else if (cmd && e.shiftKey && e.code === "KeyV" && canPreview()) {
        handled();
        toggleMarkdownPreview();
      } else if (cmd && !e.shiftKey && e.key === "b") {
        handled();
        toggleSidebar();
      } else if (e.ctrlKey && !e.metaKey && e.code === "Backquote") {
        handled();
        if (e.shiftKey) void newTerminal(defaultTermKind());
        else toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <ActivityBar />
        <Group orientation="horizontal" className="min-w-0 flex-1">
          <Panel
            panelRef={sidebarPanel}
            collapsible
            collapsedSize={0}
            defaultSize={280}
            minSize={180}
            maxSize="60"
            onResize={(size) => {
              // Dragging the sidebar closed/open updates the store too.
              const open = size.inPixels > 0;
              if (open !== useApp.getState().sidebarOpen) toggleSidebar(open);
            }}
          >
            <Sidebar />
          </Panel>
          <Separator className="w-px" />
          <Panel minSize={300}>
            <Group orientation="vertical">
              <Panel minSize={120}>
                <EditorArea />
              </Panel>
              <Separator className="h-px" />
              <Panel
                panelRef={terminalPanel}
                collapsible
                collapsedSize={0}
                defaultSize={0}
                minSize={100}
                onResize={(size) => {
                  // Dragging the panel closed/open updates the store too.
                  const open = size.inPixels > 0;
                  if (open !== useApp.getState().terminalOpen) toggleTerminal(open);
                }}
              >
                <TerminalPanel />
              </Panel>
            </Group>
          </Panel>
        </Group>
      </div>
      <StatusBar />
      <Dialogs />
      <Toast />
    </div>
  );
}
