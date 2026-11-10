import { redirect } from "next/navigation";

// The room is the product; the old Board lives at /board.
export default function Home() {
  redirect("/chat");
}
