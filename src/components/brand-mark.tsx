import { cn } from "@/lib/cn";

/** Casefile Jobs' "C" mark, as in src/app/icon.svg, in the primary colours, so it turns light in the dark scheme. Decorative: put the name next to it. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="64" height="64" rx="14.08" className="fill-primary" />
      <path
        className="fill-on-primary"
        transform="matrix(0.02844 0 0 -0.02844 12.163 51.624)"
        d="M873 80Q947 80 1014.0 92.0Q1081 104 1154 132L1101 91L1253 370H1307L1271 55Q1197 21 1084.5 -0.5Q972 -22 845 -22Q673 -22 533.5 23.5Q394 69 294.5 157.0Q195 245 141.5 371.0Q88 497 88 658Q88 870 183.0 1028.5Q278 1187 456.0 1274.5Q634 1362 882 1362Q945 1362 1007.0 1354.5Q1069 1347 1154 1327L1093 1314L1220 1402H1245L1306 931L1255 920L1078 1231L1132 1175Q1049 1223 981.0 1241.0Q913 1259 835 1259Q705 1259 605.5 1223.5Q506 1188 439.5 1120.5Q373 1053 339.0 955.5Q305 858 305 734Q305 575 347.5 453.0Q390 331 466.5 248.0Q543 165 647.0 122.5Q751 80 873 80Z"
      />
    </svg>
  );
}
