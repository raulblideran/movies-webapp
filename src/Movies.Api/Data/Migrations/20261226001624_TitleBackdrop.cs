using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Movies.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class TitleBackdrop : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "BackdropPath",
                table: "Titles",
                type: "TEXT",
                maxLength: 200,
                nullable: true);

            // every linked title is looked up again on TMDB's next pass (shortly after startup), for its artwork
            migrationBuilder.Sql("UPDATE Titles SET TmdbSyncedAt = NULL WHERE TmdbId IS NOT NULL AND TmdbMediaType IS NOT NULL;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "BackdropPath",
                table: "Titles");
        }
    }
}
