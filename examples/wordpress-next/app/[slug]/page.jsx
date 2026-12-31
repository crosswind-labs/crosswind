import { notFound, redirect } from "next/navigation";
import { CrosswindStyles } from "@crosswindcss/next";
import { PagePendingError } from "@crosswindcss/next/delivery";
import { page } from "../../lib/site.mjs";
import { Shell } from "../../components/Shell";
import { blocks } from "../../components/registry.mjs";
import build from "../../.crosswind/build.json";

export const dynamic = "force-dynamic";

export default async function Entry({ params }) {
  const { slug } = await params;
  let pair;
  try {
    pair = await page(slug);
  } catch (error) {
    if (error instanceof PagePendingError) redirect("/updating");
    throw error;
  }
  if (!pair) notFound();
  return (
    <>
      <CrosswindStyles manifest={pair.manifest} />
      <Shell
        page={pair.data}
        build={build.id}
        revision={pair.styleRevision}
        pageRevision={pair.pageRevision}
        retained={pair.retained}
      >
        {pair.data.blocks.map((block, index) => {
          if (!Object.hasOwn(blocks, block.name)) throw Error("Unmapped page block " + block.name);
          const Block = blocks[block.name];
          return (
            <Block
              key={index}
              text={block.text}
              spacing={block.spacing === "lg:py-24" ? block.spacing : ""}
            />
          );
        })}
      </Shell>
    </>
  );
}
