import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The page's own shape: title and account, section tabs, three figures, level tabs, filters, the table. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-5">
      <div className="flex flex-wrap justify-between gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-64 max-w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
      <div className="grid max-w-3xl grid-cols-3 gap-x-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-2">
            <Skeleton className="h-3.5 w-20 max-w-full" />
            <Skeleton className="h-8 w-28 max-w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-10 w-full" />
      <div className="flex flex-wrap items-end gap-3">
        {["@md/main:w-64", "@md/main:w-56", "@md/main:w-48"].map((width) => (
          <div key={width} className={`grid w-full gap-1.5 ${width}`}>
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </div>
      <SkeletonTable cols={6} rows={8} className="px-0" />
    </SkeletonPage>
  );
}
