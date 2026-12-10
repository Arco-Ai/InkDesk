import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';

/**
 * 兜底错误边界。
 *
 * 没有它，任何一次渲染异常都是"整页白"，用户看到的只是空白，
 * 连报错都看不到——排查时最难受的就是这种。宁可糊一张粗糙的错误卡片。
 */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    console.error('界面崩溃', error);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ maxWidth: '36em', margin: '12vh auto', lineHeight: 1.9, padding: '0 24px' }}>
        <h2 style={{ fontFamily: 'Songti SC, SimSun, serif' }}>界面出错了</h2>
        <p style={{ color: '#8c3b31', fontSize: 13 }}>{this.state.error.message}</p>
        <pre style={{ fontSize: 11, color: '#8a8175', whiteSpace: 'pre-wrap' }}>{this.state.error.stack?.slice(0, 800)}</pre>
        <button onClick={() => location.reload()}>重新加载</button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Boundary>
      <App />
    </Boundary>
  </StrictMode>,
);
