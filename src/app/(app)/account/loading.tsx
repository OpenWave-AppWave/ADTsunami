import { Skeleton, SkeletonPage } from "@/components/skeleton";

/**
 * Account loading (after 1 s): the title line, then the profile and password sections as they are drawn: the 40 px
 * heading row and labelled fields in the form's 448 px column.
 */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-3xl gap-10">
      <div className="flex h-8 items-center">
        <Skeleton className="h-6 w-28" />
      </div>
      {[2, 3].map((fields) => (
        <div key={fields} className="grid max-w-md gap-4">
          <div className="flex h-10 items-center">
            <Skeleton className="h-3.5 w-24" />
          </div>
          {Array.from({ length: fields }, (_, i) => (
            <div key={i} className="grid gap-1.5">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-8 w-full" />
            </div>
          ))}
        </div>
      ))}
    </SkeletonPage>
  );
}
