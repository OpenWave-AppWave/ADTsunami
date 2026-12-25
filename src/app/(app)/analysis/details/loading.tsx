import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The details' own shape: header, tabs, filters, the four lanes and the table. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-5">
      <div className="flex flex-wrap justify-between gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-64 max-w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
      <div className="flex flex-wrap items-end gap-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-48" />
        ))}
      </div>
      <div className="grid gap-8 @3xl/main:grid-cols-2 @5xl/main:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-40" />
        ))}
      </div>
      <SkeletonTable cols={6} rows={8} className="px-0" />
    </SkeletonPage>
  );
}
