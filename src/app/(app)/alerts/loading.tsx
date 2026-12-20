import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The alerts page at its real sizes: title, open alerts, then the rules beside their form. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <Skeleton className="h-8 w-40" />
      <div className="grid gap-3">
        <Skeleton className="h-4 w-36" />
        <SkeletonTable cols={6} rows={3} />
      </div>
      <div className="grid gap-3">
        <Skeleton className="h-4 w-24" />
        <SkeletonTable cols={7} rows={4} />
      </div>
    </SkeletonPage>
  );
}
