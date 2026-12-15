import { diagnostics } from './diagnostics.js';
import { h, render } from 'preact';
import { joinTrystero } from './transport.js';
import { App, applyTheme, readTheme } from './ui.js';

window.addEventListener('pagehide', () => diagnostics.flush());
window.addEventListener('error', e => diagnostics.error('error', e.error));
window.addEventListener('unhandledrejection', e => diagnostics.error('rejection', e.reason));

const mount = document.getElementById('app');
if (!mount) throw new Error('no #app element to render into');

applyTheme(readTheme());
render(h(App, { loadRoom: joinTrystero }), mount);
