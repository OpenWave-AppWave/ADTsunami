import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/**
 * Team loading (after 1 s): the title line, the invite section (heading row, help line, the e-mail field and its
 * button) and the members table, each at the size it is drawn at.
 */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="flex h-8 items-center">
        <Skeleton className="h-6 w-28" />
      </div>
      <div className="grid gap-5">
        <div className="grid gap-2">
          <div className="flex h-10 items-center">
            <Skeleton className="h-3.5 w-32" />
          </div>
          <Skeleton className="h-3.5 w-full max-w-prose" />
        </div>
        <div className="grid max-w-xl gap-3 @xl/main:grid-cols-[minmax(0,1fr)_auto] @xl/main:items-end">
          <div className="grid gap-1.5">
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="h-8 w-full" />
          </div>
          <Skeleton className="h-8 w-28 justify-self-start" />
        </div>
      </div>
      <div className="grid gap-3">
        <div className="flex h-10 items-center">
          <Skeleton className="h-3.5 w-28" />
        </div>
        <SkeletonTable rows={4} cols={3} />
      </div>
    </SkeletonPage>
  );
}
