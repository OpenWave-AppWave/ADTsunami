import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The account page at its real sizes: title, the sync status line, six figures, the campaigns table. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-6">
        <div className="grid gap-2">
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-4 w-80" />
        </div>
        <div className="flex flex-wrap gap-x-12 gap-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="grid gap-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-32" />
            </div>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 @3xl/main:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="grid gap-2">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-6 w-28" />
          </div>
        ))}
      </div>
      <SkeletonTable cols={7} />
    </SkeletonPage>
  );
}
