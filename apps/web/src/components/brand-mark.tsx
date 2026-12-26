/**
 * 向野 / Morrow 品牌图标：深森绿底板 + 暖象牙白等高线山脊 + 晨星。
 *
 * 32×32 viewBox，几何按 16px / 24px / 32px 光栅化校过：四条脊线在小尺寸下
 * 仍是彼此分离的线，不会糊成一团。顶栏与 favicon 共用同一份路径，
 * favicon（apps/web/public/favicon.svg）需与本文件保持一致。
 */
export function BrandMark({ className = '' }: { className?: string }) {
  return (
    <svg className={`brand-mark-art ${className}`.trim()} viewBox="0 0 32 32" role="presentation" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="6" fill="#1E3A2F" />
      <g fill="none" stroke="#F5F2EA" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 20.8C7.6 20.6 10.4 18.8 13.8 17.8 17.2 16.8 21 13.2 22.4 11.8 24 12.1 26.4 13.6 29 15.4" />
        <path d="M3 23.6C7.6 23.4 10.6 21.6 14 20.6 17.4 19.6 20.8 16.6 22 15.2 23.7 15.5 26.2 16.8 29 18.8" />
        <path d="M3 26.6C7.6 26.4 10.8 24.6 14.2 23.6 17.6 22.6 20.4 20.4 21.4 18.8 23.2 19.1 25.8 20.4 29 22.4" />
        <path d="M3 29.4C7.6 29.2 11 27.4 14.4 26.4 17.8 25.4 20 23.6 20.8 22.4 22.6 22.7 25.8 23.8 29 25.8" />
      </g>
      <circle cx="22.4" cy="7.2" r="1.6" fill="#F5F2EA" />
    </svg>
  );
}
