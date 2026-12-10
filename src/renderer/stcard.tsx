import { useEffect, useState } from 'react';
import { stCardToLore, stCardToModPrompt, type StCard } from '../core/import/stcard.js';
import { LORE_TRIGGERS, splitKeys, type LoreTrigger } from '../shared/lore.js';

/**
 * 角色卡导入的确认框。
 *
 * 为什么要先摆出来再入库：卡片里常常带着"说话示例"和"作者备注"，
 * 那是给聊天模型看的，直接塞进设定库会污染写作提示词。
 * 让人看一眼、删掉不想要的段，比事后在几百条设定里找强。
 */

export interface StCardSubmit {
  title: string;
  keys: string[];
  body: string;
  trigger: LoreTrigger;
  alsoMod: boolean;
  modName: string;
  modPrompt: string;
}

const SPEC_LABEL: Record<StCard['spec'], string> = {
  v1: 'v1 旧版卡',
  v2: 'v2 标准卡',
  v3: 'v3 新版卡',
};

export function StCardDialog(props: {
  card: StCard;
  fileName: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (v: StCardSubmit) => void;
}) {
  const draft = stCardToLore(props.card);
  const [title, setTitle] = useState(draft.title);
  const [keys, setKeys] = useState(draft.keys.join('，'));
  const [body, setBody] = useState(draft.body);
  const [trigger, setTrigger] = useState<LoreTrigger>('key');
  const [alsoMod, setAlsoMod] = useState(false);
  const [modName, setModName] = useState(`${props.card.name} · 说话方式`);
  const [modPrompt, setModPrompt] = useState(() => stCardToModPrompt(props.card));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const parsedKeys = splitKeys(keys);
  const needKeys = trigger !== 'always';
  const blocked = props.busy || !title.trim() || !body.trim() || (needKeys && parsedKeys.length === 0);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog stcard" role="dialog" aria-modal="true">
        <div className="dialog-title">导入角色卡</div>
        <div className="agent-lead">
          认出了「{props.card.name}」（{SPEC_LABEL[props.card.spec]}
          {props.fileName ? ` · ${props.fileName}` : ''}）。下面是要入库的内容，可以先删掉不想要的段。
        </div>

        {props.card.tags.length > 0 && (
          <div className="style-punct">
            {props.card.tags.map((t) => (
              <span className="style-chip" key={t}>
                {t}
              </span>
            ))}
          </div>
        )}

        <div className="style-two">
          <label className="prov-field">
            <span className="prov-label">标题</span>
            <input className="dialog-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="prov-field">
            <span className="prov-label">触发词（逗号分隔）</span>
            <input className="dialog-input" value={keys} onChange={(e) => setKeys(e.target.value)} />
          </label>
        </div>

        <div className="prov-field">
          <span className="prov-label">什么时候带</span>
          <div className="lore-triggers">
            {LORE_TRIGGERS.map((t) => (
              <button
                key={t.value}
                className={`lore-trigger-btn ${trigger === t.value ? 'on' : ''}`}
                onClick={() => setTrigger(t.value)}
                title={t.hint}
              >
                {t.label}
              </button>
            ))}
          </div>
          <span className="prov-hint">
            {needKeys
              ? parsedKeys.length
                ? `已认到 ${parsedKeys.length} 个：${parsedKeys.join('、')}`
                : '至少要一个词，否则它永远不会被带进去'
              : '常驻：每一轮都带，吃预算'}
          </span>
        </div>

        <div className="dialog-label">正文（会原样送进提示词）</div>
        <textarea className="dialog-area stcard-body" rows={10} value={body} onChange={(e) => setBody(e.target.value)} />

        <label className="mod-claim on" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={alsoMod} onChange={(e) => setAlsoMod(e.target.checked)} />
          顺手把「怎么说话」存成一个 MOD（作用域留空：全书可用，由你自己收窄）
        </label>
        {alsoMod && (
          <>
            <div className="dialog-label">MOD 名字</div>
            <input className="dialog-input" value={modName} onChange={(e) => setModName(e.target.value)} />
            <div className="dialog-label">MOD 提示词</div>
            <textarea
              className="dialog-area"
              rows={5}
              value={modPrompt}
              onChange={(e) => setModPrompt(e.target.value)}
            />
          </>
        )}

        {props.error && <div className="dialog-error">{props.error}</div>}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={blocked}
            onClick={() =>
              props.onSubmit({
                title: title.trim(),
                keys: parsedKeys,
                body,
                trigger,
                alsoMod,
                modName: modName.trim(),
                modPrompt,
              })
            }
          >
            {props.busy ? '入库中…' : alsoMod ? '入库并存成 MOD' : '存进设定库'}
          </button>
        </div>
      </div>
    </div>
  );
}
