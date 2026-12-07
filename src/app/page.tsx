import { redirect } from "next/navigation";

// The site opens on what is looked at every day.
export default function HomePage(): never {
  redirect("/signals");
}
