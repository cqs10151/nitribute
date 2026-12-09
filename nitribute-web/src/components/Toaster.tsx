// Toast 提示组件
import { createContext, useContext, useState, useCallback, useRef, ReactNode } from 'react';

interface Toast {
  id: number;
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
  duration?: number;
}

interface ToasterContextValue {
  showToast: (message: string, type?: Toast['type'], duration?: number) => void;
  success: (msg: string, duration?: number) => void;
  error: (msg: string, duration?: number) => void;
  warning: (msg: string, duration?: number) => void;
  info: (msg: string, duration?: number) => void;
}

const ToasterContext = createContext<ToasterContextValue | null>(null);

export function useToaster() {
  const ctx = useContext(ToasterContext);
  if (!ctx) throw new Error('useToaster 必须在 ToasterProvider 内使用');
  return ctx;
}

export function ToasterProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idCounter = useRef(0);

  const showToast = useCallback((message: string, type: Toast['type'] = 'info', duration = 3000) => {
    const id = ++idCounter.current;
    setToasts(prev => [...prev, { id, message, type, duration }]);
    if (duration > 0) {
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id));
      }, duration);
    }
  }, []);

  const removeToast = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  return (
    <ToasterContext.Provider value={{
      showToast,
      success: (msg, d) => showToast(msg, 'success', d),
      error: (msg, d) => showToast(msg, 'error', d),
      warning: (msg, d) => showToast(msg, 'warning', d),
      info: (msg, d) => showToast(msg, 'info', d),
    }}>
      {children}
      <ToasterContainer toasts={toasts} onRemove={removeToast} />
    </ToasterContext.Provider>
  );
}

function ToasterContainer({ toasts, onRemove }: { toasts: Toast[]; onRemove: (id: number) => void }) {
  const typeStyles: Record<Toast['type'], string> = {
    success: 'bg-green-600',
    error: 'bg-red-600',
    warning: 'bg-yellow-600',
    info: 'bg-primary-600',
  };
  const icons: Record<Toast['type'], React.ReactNode> = {
    success: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>,
    error: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>,
    warning: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>,
    info: <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
      {toasts.map(toast => (
        <div
          key={toast.id}
          className={`flex items-center gap-3 px-4 py-3 rounded-lg shadow-lg text-white min-w-[280px] max-w-md animate-slide-up pointer-events-auto ${typeStyles[toast.type]}`}
          role="alert"
        >
          {icons[toast.type]}
          <p className="flex-1 text-sm">{toast.message}</p>
          <button
            onClick={() => onRemove(toast.id)}
            className="text-white/70 hover:text-white p-1"
            aria-label="关闭"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

/** 全局 Toaster 组件（用于 App 根节点，包含 Provider） */
export function Toaster() {
  return <ToasterProvider><div id="toaster-root" /></ToasterProvider>;
}