import Link from "next/link";

import { ScreenMessage } from "@/components/screen-message";
import { buttonClassName } from "@/components/ui/button";

export default function NotFound() {
  return (
    <ScreenMessage
      title="Resume group not found"
      actions={
        <Link href="/groups" className={buttonClassName("primary")}>
          Back to resume groups
        </Link>
      }
    >
      <p>That resume group may have been deleted. Any applications that used it kept their own copy or frozen snapshot.</p>
    </ScreenMessage>
  );
}
