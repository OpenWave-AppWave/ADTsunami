import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The campaign page at its real sizes: back link and title, status and budget, ad sets, ads. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-72" />
      </div>
      <div className="flex gap-x-12">
        {[0, 1].map((i) => (
          <div key={i} className="grid gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-4 w-36" />
          </div>
        ))}
      </div>
      <SkeletonTable cols={4} rows={3} />
      <SkeletonTable cols={3} rows={4} />
    </SkeletonPage>
  );
}
