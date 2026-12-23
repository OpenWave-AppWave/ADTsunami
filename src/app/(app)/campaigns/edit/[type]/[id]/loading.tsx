import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The edit form at its real sizes: back link and title, then its sections. */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-3xl gap-10">
      <div className="grid gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72 max-w-full" />
      </div>
      <div className="grid gap-5">
        {["h-28", "h-40", "h-72"].map((height) => (
          <Skeleton key={height} className={height} />
        ))}
      </div>
    </SkeletonPage>
  );
}
