import { Skeleton, SkeletonPage } from "@/components/skeleton";

/**
 * Integrations loading (after 1 s): the page's own shape, so nothing moves when it arrives. The title, its line and the
 * links to the groups, then a group with two service cards: a name, the intro, the status badge and a button.
 */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-work gap-10">
      <div className="grid gap-4">
        <div className="grid gap-1">
          <div className="flex h-8 items-center">
            <Skeleton className="h-6 w-40" />
          </div>
          <Skeleton className="h-3.5 w-64 max-w-full" />
        </div>
        <Skeleton className="h-3.5 w-80 max-w-full" />
      </div>
      <div className="grid gap-3">
        <div className="grid gap-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-3.5 w-full max-w-prose" />
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="surface-panel grid gap-5 p-4">
            <div className="grid gap-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3.5 w-full max-w-prose" />
            </div>
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-8 w-24" />
          </div>
        ))}
      </div>
    </SkeletonPage>
  );
}
