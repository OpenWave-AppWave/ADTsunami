import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The page's own shape: title, what to compare, the two pickers and the period, then the key numbers. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <div className="grid gap-5">
        <Skeleton className="h-7 w-72 max-w-full" />
        <div className="grid gap-x-8 gap-y-4 @2xl/main:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="grid gap-1.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-8" />
            </div>
          ))}
        </div>
        <div className="grid gap-1.5 @4xl/main:w-56">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-8" />
        </div>
      </div>
      <div className="grid gap-3">
        <Skeleton className="h-4 w-32" />
        <SkeletonTable cols={5} rows={10} className="px-0" />
      </div>
    </SkeletonPage>
  );
}
