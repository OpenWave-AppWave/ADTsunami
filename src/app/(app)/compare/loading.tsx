import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-36 w-full rounded-lg" />
      <SkeletonTable cols={5} rows={10} />
    </SkeletonPage>
  );
}
