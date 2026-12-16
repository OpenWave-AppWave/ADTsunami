import { Skeleton, SkeletonPage, SkeletonStats, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-16 w-full rounded-lg" />
      <SkeletonStats />
      <SkeletonTable cols={8} rows={8} />
    </SkeletonPage>
  );
}
