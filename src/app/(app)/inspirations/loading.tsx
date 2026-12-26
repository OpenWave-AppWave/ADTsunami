import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The three lists share their shape: title, tabs, a row of controls, cards. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-8">
      <div className="grid gap-2">
        <Skeleton className="h-8 w-44" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <Skeleton className="h-10 w-72 max-w-full" />
      <Skeleton className="h-10 w-full max-w-3xl" />
      <div className="grid gap-4 @4xl/main:grid-cols-2 @7xl/main:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-80" />
        ))}
      </div>
    </SkeletonPage>
  );
}
