import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The list's own shape: title, quick views, stage tabs, the filter row, then the table. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-5">
      <div className="grid gap-2">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-8 w-[28rem] max-w-full" />
      <Skeleton className="h-10 w-full" />
      <div className="flex flex-wrap items-end gap-3">
        {["@md/main:w-64", "@md/main:w-48", "@md/main:w-60", "@md/main:w-60", "@md/main:w-56", "@md/main:w-56"].map((width, i) => (
          <div key={i} className={`grid w-full gap-1.5 ${width}`}>
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </div>
      <SkeletonTable cols={5} rows={8} className="px-0" />
    </SkeletonPage>
  );
}
