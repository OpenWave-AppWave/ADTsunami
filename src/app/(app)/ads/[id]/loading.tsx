import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The ad page at its real sizes: back link and title, the results figures, then preview beside the trend. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-3">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-8 w-72" />
      </div>
      <div className="grid gap-4">
        <div className="grid grid-cols-3 gap-x-4 @xl/main:gap-x-8">
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid gap-2">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-8 w-32 max-w-full" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-4 @3xl/main:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="grid gap-2">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-6 w-24" />
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-x-8 gap-y-10 @4xl/main:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <Skeleton className="aspect-[4/5] w-full" />
        <Skeleton className="h-80" />
      </div>
    </SkeletonPage>
  );
}
