import { STYLE_ID } from './constants';

/** Inject a <style> tag once, returning a disposer. */
export function injectStyle(id: string, css: string): () => void {
  const targetId = id || STYLE_ID;
  if (document.getElementById(targetId)) return () => {};
  const el = document.createElement('style');
  el.id = targetId;
  el.textContent = css;
  document.head.appendChild(el);
  return () => {
    if (el.parentNode) el.parentNode.removeChild(el);
  };
}
