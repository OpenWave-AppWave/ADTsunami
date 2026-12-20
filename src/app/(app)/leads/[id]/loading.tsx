import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The lead page's own shape: back link and title, then the sections on the left and the work column on the right. */
export default function Loading() {
  const field = (
    <div className="grid gap-1.5">
      <Skeleton className="h-3.5 w-24" />
      <Skeleton className="h-8 w-full" />
    </div>
  );
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid items-start gap-x-12 gap-y-10 @4xl/main:grid-cols-[minmax(0,1fr)_20rem] @5xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid content-start gap-10">
          <div className="grid gap-3">
            <Skeleton className="h-4 w-20" />
            <div className="grid gap-4 @2xl/main:grid-cols-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="grid gap-1.5">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-4 w-48 max-w-full" />
                </div>
              ))}
            </div>
          </div>
          <div className="grid gap-3">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-4 w-full max-w-prose" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        </div>
        <div className="grid content-start gap-6">
          <Skeleton className="h-4 w-28" />
          {field}
          {field}
          {field}
        </div>
      </div>
    </SkeletonPage>
  );
}
