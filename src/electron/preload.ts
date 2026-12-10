import { contextBridge, ipcRenderer } from 'electron';

/**
 * 渲染层与外壳之间唯一的桥。
 *
 * 只有一件事必须穿过边界：选目录。渲染层跑在沙箱里（contextIsolation + 无 Node），
 * 拿不到系统对话框；为了它把 nodeIntegration 打开，等于把整条文件系统交给页面脚本。
 * 所以只暴露这一个函数，而且它只能"让用户挑一个目录"，别的什么都做不了。
 */
contextBridge.exposeInMainWorld('inkdesk', {
  isDesktop: true,
  pickDir: (): Promise<string | null> => ipcRenderer.invoke('inkdesk:pick-dir'),
});
