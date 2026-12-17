import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-40" />
      <SkeletonTable cols={6} rows={3} />
      <SkeletonTable cols={7} rows={4} />
    </SkeletonPage>
  );
}
