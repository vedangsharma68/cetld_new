import Image from "next/image";
import Link from "next/link";

export function LegacyBrand() {
  return (
    <Link className="cetld-brand" href="/" aria-label="Cetld home">
      <Image src="/favicon.svg" width={38} height={38} alt="" />
      cetld
    </Link>
  );
}
