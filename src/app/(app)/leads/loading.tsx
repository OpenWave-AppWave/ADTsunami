import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-9 w-full" />
      <SkeletonTable cols={8} rows={8} />
    </SkeletonPage>
  );
}
