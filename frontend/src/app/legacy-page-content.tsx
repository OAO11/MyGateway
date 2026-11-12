export function LegacyPageContent({
  page,
  markup,
}: {
  page: string;
  markup: string;
}) {
  return (
    <div
      className="legacy-page-content"
      data-feature={page}
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
