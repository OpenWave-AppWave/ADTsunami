import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The ad's edit form at its real sizes, with the preview beside it. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72 max-w-full" />
      </div>
      <div className="grid items-start gap-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="grid gap-5">
          {["h-28", "h-96", "h-28"].map((height, i) => (
            <Skeleton key={i} className={height} />
          ))}
        </div>
        <Skeleton className="h-[32rem]" />
      </div>
    </SkeletonPage>
  );
}
