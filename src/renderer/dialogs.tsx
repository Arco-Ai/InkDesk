import { useEffect, useRef, useState } from 'react';

/**
 * 站内弹窗。
 *
 * 存在的唯一原因：**Electron 不支持 `window.prompt`**。
 * 它不但不弹，还直接返回 null　——用户点「新建作品」什么都不会发生，
 * 也没有任何报错。这是打包后才暴露的一类 bug：浏览器里全好，壳子里全哑。
 * 所以凡是需要用户输入的地方，一律走这里，不用任何 window.* 对话框。
 */
export interface PromptSpec {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
  hint?: string;
  /** 多行（改正文用） */
  multiline?: boolean;
  /** 必填；false 时空值也能确认（章节名可留空，自动编号） */
  required?: boolean;
  confirmText?: string;
  /** 口令：遮住输入的内容，并按下限校验 */
  secret?: boolean;
  /** 最少字符数。口令用 4，书名不用 */
  minLength?: number;
  /** 提交失败时的说明：口令错、名字重了，都留在弹窗里说 */
  error?: string;
  /** 正在提交：按钮变成「处理中…」且不能再点 */
  busy?: boolean;
}

export function PromptDialog(props: {
  spec: PromptSpec;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}) {
  const { spec } = props;
  const [value, setValue] = useState(spec.value ?? '');
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  /**
   * 口令也 trim：前后多出来的空格是手滑，不是密码的一部分。
   * 上锁与解锁都走这一个函数，所以两边对「空格」的处理必然一致。
   */
  const eff = value.trim();
  const tooShort = spec.minLength ? eff.length < spec.minLength : false;
  const blocked = (spec.required ? !eff : false) || tooShort || spec.busy === true;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onCancel();
      }
      if (e.key === 'Enter' && !spec.multiline && !e.shiftKey) {
        e.preventDefault();
        if (!blocked) props.onConfirm(eff);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [blocked, eff, spec.multiline, props]);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true">
        <div className="dialog-title">{spec.title}</div>
        {spec.label && <div className="dialog-label">{spec.label}</div>}
        {spec.multiline ? (
          <textarea
            ref={(el) => {
              inputRef.current = el;
            }}
            className="dialog-area"
            value={value}
            placeholder={spec.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <input
            ref={(el) => {
              inputRef.current = el;
            }}
            className="dialog-input"
            type={spec.secret ? 'password' : 'text'}
            autoComplete="off"
            value={value}
            placeholder={spec.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        {spec.error && <div className="dialog-error">{spec.error}</div>}
        {spec.hint && <div className="dialog-hint">{spec.hint}</div>}
        <div className="dialog-actions">
          <button className="ghost" onClick={props.onCancel}>
            取消
          </button>
          <button className="primary" disabled={blocked} onClick={() => props.onConfirm(eff)}>
            {spec.busy ? '处理中…' : (spec.confirmText ?? '确定')}
          </button>
        </div>
      </div>
    </div>
  );
}
