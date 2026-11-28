import type { Metadata } from "next";
import { Sparkles } from "lucide-react";
import AsyncState from "@/components/site/AsyncState";
import { interestModuleByHref, type InterestModule } from "@/lib/interest-modules";
import { buildInterestMetadata } from "@/lib/page-metadata";
import { getReportsService, type ReportsPublicBundle } from "@/server/modules/reports";
import { loadSiteSettings } from "@/server/modules/site-settings";
import ReportsClient from "./ReportsClient";

export const revalidate = 60;

function requireModule(href: string): InterestModule {
  const entry = interestModuleByHref(href);
  if (!entry) throw new Error(`Missing interest module: ${href}`);
  return entry;
}

const MODULE = requireModule("/reports");

export async function generateMetadata(): Promise<Metadata> {
  const { profile } = await loadSiteSettings();
  return buildInterestMetadata({
    title: `${MODULE.pageTitle} · ${profile.siteTitle}`,
    description: MODULE.description,
    path: MODULE.href,
    indexable: MODULE.indexable,
  });
}

export default async function ReportsPage() {
  let bundle: ReportsPublicBundle | null = null;
  let failed = false;

  try {
    bundle = await getReportsService().getPublicBundle();
  } catch (error) {
    console.error("Failed to build quantified life reports", error);
    failed = true;
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 relative z-10 sm:px-6 lg:px-8">
      {failed || !bundle ? (
        <>
          <div className="mb-6">
            <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-white md:text-3xl">
              <Sparkles className="h-6 w-6 text-sky-500" />
              {MODULE.pageTitle}
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              跨模块量化指标暂时无法读取
            </p>
          </div>
          <AsyncState
            tone="error"
            title="量化周报加载失败"
            description="数据暂时无法汇总，请稍后刷新页面重试。"
            actionLabel="重新加载"
            actionHref="/reports"
          />
        </>
      ) : (
        <ReportsClient initialBundle={bundle} pageTitle={MODULE.pageTitle} />
      )}
    </div>
  );
}
