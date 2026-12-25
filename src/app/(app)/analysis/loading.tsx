import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The overview's own shape: header, tabs, the sentence, two rows of figures, the changes beside what needs attention. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-5">
      <div className="flex flex-wrap justify-between gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-96 max-w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-8 w-full max-w-3xl" />
      {[3, 5].map((n) => (
        <div key={n} className="grid grid-cols-2 gap-x-8 gap-y-4 @3xl/main:grid-cols-5">
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className="grid gap-2">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-8 w-28 max-w-full" />
            </div>
          ))}
        </div>
      ))}
      <div className="grid grid-cols-1 gap-x-8 gap-y-10 @5xl/main:grid-cols-6">
        <SkeletonTable cols={5} className="px-0 @5xl/main:col-span-4" />
        <Skeleton className="h-64 @5xl/main:col-span-2" />
      </div>
    </SkeletonPage>
  );
}
