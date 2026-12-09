// 页脚：紧凑单行声明（免责提示 + SOURCES.yaml 授权链接），不再占半屏的三栏大页脚。
import { Link } from 'react-router-dom';
import { getDisclaimer } from '../engine/contracts';

const base = import.meta.env.BASE_URL || '/';

export function Footer() {
  return (
    <footer className="border-t border-[#e6e3da] bg-white">
      <div className="mx-auto max-w-5xl px-4 py-5">
        <p className="text-center text-xs leading-relaxed text-gray-500">
          <span>
            致敬倪师 · 离线中医经典学习工具 · 内容仅供学习研究，不构成诊断、处方或治疗建议，不可替代执业医师面诊
          </span>
          {' · '}
          <a href={`${base}SOURCES.yaml`} className="underline hover:text-primary-600">
            数据来源与授权（SOURCES.yaml）
          </a>
        </p>
        <p className="mt-1 text-center text-[11px] text-gray-400">
          {getDisclaimer().replace('【免责声明】', '').trim()}
        </p>
      </div>
    </footer>
  );
}
