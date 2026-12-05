// Widget: a glanceable view of the latest NDX dashboard snapshot —
// the NDX close with its daily change, and the five indicator states.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId, widgetSize } from "./spaceTarget";

const SHORT = ["价格", "宽度", "风险", "资金", "基本面"];

function toneClass(tone: string): string {
  // Darker shades on light surfaces for contrast; brighter on dark.
  if (tone === "ok") return "text-[#0c7a52] dark:text-[#1baf7a]";
  if (tone === "warn") return "text-[#96690c] dark:text-[#e0a02e]";
  if (tone === "bad") return "text-[#c62f2e] dark:text-[#e34948]";
  return "text-[#6f6d68] dark:text-[#898781]";
}

export function Widget() {
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const size = widgetSize ?? "small";
  const payload = dash.data?.payload ?? null;
  const report = payload?.report ?? null;

  const ndx = report?.ndx ?? [];
  const current = ndx[ndx.length - 1];
  const previous = ndx[ndx.length - 2];
  const change =
    typeof current === "number" && typeof previous === "number" && previous > 0
      ? ((current / previous - 1) * 100).toFixed(2)
      : null;

  return (
    <div
      className="flex h-screen w-screen flex-col justify-center gap-1.5 overflow-hidden p-3"
      data-widget={widgetId ?? "default"}
      data-widget-size={size}
    >
      {dash.isPending ? (
        <p className="text-center text-sm text-[#6f6d68] dark:text-[#898781]">正在加载…</p>
      ) : !report ? (
        <p className="text-center text-sm text-[#6f6d68] dark:text-[#898781]">暂无数据，打开看板同步</p>
      ) : (
        <>
          <p className="text-[11px] text-[#6f6d68] dark:text-[#898781]">{report.date} 收盘</p>
          <p className="text-xl font-semibold tabular-nums leading-tight">
            NDX{" "}
            {typeof current === "number"
              ? Math.trunc(current).toLocaleString("zh-CN")
              : "—"}
            {change ? (
              <span
                className={`ml-1.5 text-sm font-medium ${
                  change.startsWith("-")
                    ? "text-[#c62f2e] dark:text-[#e34948]"
                    : "text-[#0c7a52] dark:text-[#1baf7a]"
                }`}
              >
                {change.startsWith("-") ? "" : "+"}
                {change}%
              </span>
            ) : null}
          </p>
          {size !== "small" && size !== "watch" && size !== "watch_round" ? (
            <ul className="mt-0.5 space-y-0.5">
              {report.cards.map((card, i) => (
                <li key={card.t} className="flex flex-nowrap items-baseline gap-1.5 text-xs">
                  <span className="shrink-0 text-[#6f6d68] dark:text-[#898781]">{SHORT[i]}</span>
                  <span className={`shrink-0 whitespace-nowrap font-semibold ${toneClass(card.st[1])}`}>
                    {card.st[0]}
                  </span>
                  <span className="tabular-nums">{card.v}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs leading-relaxed">
              {report.cards.map((card, i) => (
                <span key={card.t}>
                  <span className={`whitespace-nowrap font-semibold ${toneClass(card.st[1])}`}>
                    {card.st[0]}
                  </span>
                  {i < report.cards.length - 1 ? " · " : ""}
                </span>
              ))}
            </p>
          )}
        </>
      )}
    </div>
  );
}
