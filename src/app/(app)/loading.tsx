import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Shown while a signed-in page loads (any page without its own skeleton). */
export default function Loading() {
  return (
    <SkeletonPage>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-48 w-full" />
    </SkeletonPage>
  );
}
