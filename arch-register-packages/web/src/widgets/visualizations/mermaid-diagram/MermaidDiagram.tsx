import { useEffect, useId, useState } from 'react';
import type { MermaidDiagramConfig } from './types';
import styles from './MermaidDiagram.module.css';

const isDarkTheme = () => document.documentElement.getAttribute('data-theme') !== 'light';

/** Tracks the app theme, which is applied as attributes/classes on the root element. */
const useIsDarkTheme = () => {
  const [dark, setDark] = useState(isDarkTheme);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDarkTheme()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class']
    });
    return () => observer.disconnect();
  }, []);
  return dark;
};

type RenderState = { svg: string } | { error: string } | undefined;

export const MermaidDiagram = ({ config }: { config: MermaidDiagramConfig }) => {
  const dark = useIsDarkTheme();
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [state, setState] = useState<RenderState>();

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: dark ? 'dark' : 'default'
        });
        const { svg } = await mermaid.render(id, config.source);
        if (!cancelled) setState({ svg });
      } catch (e) {
        // Mermaid leaves a temporary error element behind on failure
        document.getElementById(`d${id}`)?.remove();
        if (!cancelled) setState({ error: e instanceof Error ? e.message : String(e) });
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [config.source, dark, id]);

  if (!state) return <div className={styles.placeholder}>Rendering diagram…</div>;
  if ('error' in state) return <div className={styles.error}>{state.error}</div>;
  // The SVG is produced by Mermaid with securityLevel 'strict', which sanitizes the source
  return <div className={styles.diagram} dangerouslySetInnerHTML={{ __html: state.svg }} />;
};
