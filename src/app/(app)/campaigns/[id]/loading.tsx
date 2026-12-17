import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-72" />
      <Skeleton className="h-24 w-full rounded-lg" />
      <SkeletonTable cols={4} rows={3} />
      <SkeletonTable cols={3} rows={4} />
    </SkeletonPage>
  );
}
