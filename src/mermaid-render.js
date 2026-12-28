/**
 * Lazy Mermaid renderer for the notebook CodeBlock NodeView.
 *
 * Mermaid is bundled with the client (no CDN/network) but dynamically imported
 * only when a ```mermaid block appears, so notes without diagrams do not pay
 * the parse cost at startup. Renders are serialized because Mermaid keeps
 * process-wide configuration and temporary DOM while rendering.
 */
let loadPromise = null;
let queue = Promise.resolve();
let sequence = 0;

function messageOf(error) {
  return String(error?.message ?? error ?? 'Unknown Mermaid error').replace(/\s+/g, ' ').trim();
}

function prefersDarkTheme() {
  return typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme') === true;
}

async function loadMermaid() {
  if (loadPromise === null) {
    loadPromise = import('mermaid').then((module) => module.default ?? module);
  }
  return loadPromise;
}

async function renderNow(source) {
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  const id = `dsh-nb-mermaid-${Date.now().toString(36)}-${++sequence}`;
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: prefersDarkTheme() ? 'dark' : 'default',
    });
    const result = await mermaid.render(id, source);
    if (!result || typeof result.svg !== 'string' || result.svg.trim() === '') {
      throw new Error('Mermaid returned no SVG');
    }
    return {
      ok: true,
      svg: result.svg,
      diagramType: typeof result.diagramType === 'string' ? result.diagramType : '',
      warnings: Array.isArray(result.warnings) ? result.warnings.length : 0,
    };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  } finally {
    if (typeof document !== 'undefined') {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  }
}

/**
 * Render Mermaid source to an SVG string. Never throws: callers show the
 * error text in the preview. Results are queued to avoid Mermaid's shared
 * render state conflicting between multiple blocks.
 */
export function renderMermaidDiagram(source) {
  const code = String(source ?? '');
  if (code.trim() === '') return Promise.resolve({ ok: false, error: 'Empty Mermaid diagram' });
  const run = queue.then(() => renderNow(code));
  queue = run.catch(() => undefined);
  return run;
}
