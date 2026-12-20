import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** The page's own shape: title, the filters and the rule under them, the list. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-10">
      <div className="grid gap-2">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <div className="grid gap-2">
        <div className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:gap-x-4">
          {["@4xl/main:w-72", "@4xl/main:w-48"].map((width, i) => (
            <div key={i} className={`grid gap-1.5 ${width}`}>
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-8" />
            </div>
          ))}
          <Skeleton className="h-4 w-44 self-center" />
        </div>
        <Skeleton className="h-3 w-full max-w-prose" />
      </div>
      <div className="grid gap-3">
        <Skeleton className="h-4 w-40" />
        <SkeletonTable cols={6} rows={6} className="px-0" />
      </div>
    </SkeletonPage>
  );
}
