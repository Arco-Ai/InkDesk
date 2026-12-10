import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * 右键菜单。
 *
 * 不用 Electron 的原生菜单：同一套代码要在浏览器预览里也能用，
 * 而且原生菜单拿不到 React 的状态（钩选项、是不是当前在用）。
 *
 * 两级结构：一级贴着光标，二级从行右侧展开。第二级只在鼠标悬停时出现，
 * 不做点击展开——右键菜单的心理模型是「扫一眼就点」，多点一次就多余了。
 */
export interface MenuItem {
  key: string;
  label: string;
  /** 右侧灰字：快捷键、章数、当前状态 */
  hint?: string;
  /** 左边勾：收藏这类开关项 */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** 有 children 就会出二级菜单 */
  children?: MenuItem[];
  /** 分隔线：只对一级有意义 */
  separator?: boolean;
}

const MENU_W = 176;
/** 二级菜单的估宽，只用来判断"往右还有没有地方"，不用来布局 */
const SUB_W = 176;

export function ContextMenu(props: {
  x: number;
  y: number;
  items: MenuItem[];
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  const [sub, setSub] = useState<string | null>(null);
  /** 一级贴着右边墙时，二级改往左开，否则会伸到窗口外面去 */
  const [subFlip, setSubFlip] = useState(false);

  /**
   * 先按估计尺寸摆一次，挂载后再用真实尺寸纠一次。
   * 不这么做的话，靠近右下角的菜单会先闪一帧在屏幕外，再跳回来。
   */
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = props.x + r.width > vw - 8 ? Math.max(8, props.x - r.width) : props.x;
    const top = props.y + r.height > vh - 8 ? Math.max(8, props.y - r.height) : props.y;
    setPos({ left, top });
    setSubFlip(left + r.width + SUB_W + 12 > vw);
  }, [props.x, props.y, props.items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    // 滚动或改窗口大小时关掉：菜单钉在旧坐标上比关掉更让人困惑
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', props.onClose);
    window.addEventListener('scroll', props.onClose, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', props.onClose);
      window.removeEventListener('scroll', props.onClose, true);
    };
  }, [props.onClose]);

  const row = (it: MenuItem, depth = 0) => {
    if (it.separator) return <div key={it.key} className={`ctx-sep depth-${depth}`} />;
    const hasKids = Boolean(it.children?.length);
    const open = sub === it.key && hasKids;
    return (
      <div
        key={it.key}
        className="ctx-row"
        // 只有一级行才动 sub。二级里的子项（纯文本 / Markdown）如果也在这里写
        // setSub(null)，鼠标一移到子项上，整块二级菜单就被卸载了——
        // 表现是「往右移过去，菜单直接消失」。
        onMouseEnter={() => {
          if (depth === 0) setSub(hasKids ? it.key : null);
        }}
      >
        <button
          className={`ctx-item ${it.danger ? 'danger' : ''} ${it.disabled ? 'off' : ''} ${open ? 'open' : ''}`}
          disabled={it.disabled}
          onClick={() => {
            if (hasKids) {
              setSub(open ? null : it.key);
              return;
            }
            props.onPick(it.key);
          }}
        >
          <span className="ctx-tick">{it.checked ? '✓' : ''}</span>
          <span className="ctx-label">{it.label}</span>
          {it.hint && <span className="ctx-hint">{it.hint}</span>}
          {hasKids && <span className="ctx-arrow">›</span>}
        </button>

        {open && (
          <div className={`ctx-sub depth-${depth + 1} ${subFlip ? 'left' : ''}`}>
            {it.children!.map((c) => row(c, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="ctx-mask"
      onMouseDown={props.onClose}
      // 点菜单里的按钮时，click 会一路冒泡到书架根的 onClick（那里会关菜单）。
      // 二级菜单正是靠"点了还留着"才展开的，所以这里必须把 click 吃掉。
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        // 在菜单上再右键：关掉它，而不是叠出第二张
        e.preventDefault();
        props.onClose();
      }}
    >
      <div
        ref={box}
        className="ctx-menu"
        style={{ left: pos.left, top: pos.top, minWidth: MENU_W }}
        onMouseDown={(e) => e.stopPropagation()}
        // 离开整张菜单才收二级（二级在 DOM 里是它的后代，所以移进二级不算离开）
        onMouseLeave={() => setSub(null)}
      >
        {props.items.map((it) => row(it))}
      </div>
    </div>
  );
}
