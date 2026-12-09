// 页脚：极简单行声明（免责提示 + SOURCES.yaml 授权链接），不重复渲染第二行声明。
import { Link } from 'react-router-dom';

const base = import.meta.env.BASE_URL || '/';

export function Footer() {
  return (
    <footer className="no-print border-t border-[#e6e3da] bg-white">
      <div className="mx-auto max-w-5xl px-4 py-4">
        <p className="text-center text-xs leading-relaxed text-gray-500">
          致敬倪师 · 离线中医经典学习工具 · 内容仅供学习研究，不构成诊断、处方或治疗建议，不可替代执业医师面诊；身体不适请及时线下就医
          {' · '}
          <a href={`${base}SOURCES.yaml`} className="underline hover:text-primary-600">
            数据来源与授权（SOURCES.yaml）
          </a>
        </p>
      </div>
    </footer>
  );
}
