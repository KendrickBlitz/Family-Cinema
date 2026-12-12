import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { PlaybackTools } from './components/PlaybackTools';
import { recordEvent } from './utils/playbackReport';

class Recovery extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { recordEvent('crash'); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main className="grid h-screen place-content-center gap-4 bg-zinc-950 text-center text-zinc-100">
      <h1 className="text-xl font-medium">界面加载遇到问题</h1>
      <button type="button" className="rounded-lg bg-emerald-700 py-2" onClick={() => location.reload()}>重新加载</button>
      <PlaybackTools label="反馈问题" error="界面异常" />
    </main>;
  }
}

recordEvent('ready');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Recovery><App /></Recovery>
  </React.StrictMode>
);
