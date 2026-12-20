import { Skeleton, SkeletonPage } from "@/components/skeleton";

/**
 * Integrations loading (after 1 s): the page's own shape, so nothing moves when it arrives. The title line, then two
 * service sections as they are drawn: the 40 px heading row, the intro, the status badge and a labelled field.
 */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-3xl gap-10">
      <div className="flex h-8 items-center">
        <Skeleton className="h-6 w-40" />
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="grid gap-5">
          <div className="grid gap-2">
            <div className="flex h-10 items-center">
              <Skeleton className="h-3.5 w-36" />
            </div>
            <Skeleton className="h-3.5 w-full max-w-prose" />
            <Skeleton className="h-3.5 w-2/3 max-w-prose" />
          </div>
          <Skeleton className="h-5 w-28" />
          <div className="grid gap-1.5">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
      ))}
    </SkeletonPage>
  );
}
