import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/**
 * Shown while a signed-in page without its own skeleton loads (after 1 s, see SkeletonPage). It keeps the page grid:
 * the PageHeader (32 px title line, a line under it), 40 px to the first section, then a plain Panel's 40 px heading
 * row and a table on its 40 px rows, each bar at the height of the text it stands for.
 */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-1">
        <div className="flex h-8 items-center">
          <Skeleton className="h-6 w-56 max-w-full" />
        </div>
        <div className="flex h-5 items-center">
          <Skeleton className="h-3.5 w-80 max-w-full" />
        </div>
      </div>
      <div className="grid gap-3">
        <div className="flex h-10 items-center">
          <Skeleton className="h-3.5 w-32" />
        </div>
        <SkeletonTable rows={6} cols={4} />
      </div>
    </SkeletonPage>
  );
}
