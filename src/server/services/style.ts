import { sceneParagraphs } from '../../core/export/markdown.js';
import { profileStyle, styleSummary, styleToPrompt, type StyleProfile } from '../../core/style/profile.js';
import type { Db } from '../db/index.js';
import * as repo from '../db/repo.js';

/**
 * 风格学习的服务端一侧：把一本书的成稿交给 core 统计。
 *
 * 这里只做一件事——取正文。取的范围和导出完全一样（`sceneParagraphs`：
 * 只拿 kind=prose、没被丢弃的段落），所以「学出来的文风」和「导出的书」
 * 说的是同一批字，不会出现"统计了概要"这种笑话。
 */

export interface ProjectStyle {
  profile: StyleProfile;
  /** 可以直接存成 MOD 的提示词，界面上还能改 */
  prompt: string;
  /** 一句话说明，给 MOD 的 desc 用 */
  summary: string;
  /** 取了多少场：一场都没有就说明没东西可学 */
  scenes: number;
}

export function projectStyle(db: Db, projectId: string): ProjectStyle | null {
  const p = repo.loadExportProject(db, projectId);
  if (!p) return null;
  const texts = p.chapters.flatMap((c) => c.scenes.flatMap(sceneParagraphs));
  const profile = profileStyle(texts);
  return {
    profile,
    prompt: styleToPrompt(profile),
    summary: styleSummary(profile),
    scenes: p.chapters.reduce((n, c) => n + c.scenes.length, 0),
  };
}
