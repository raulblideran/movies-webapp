using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Movies.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class ReleasePhotos : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PhotoSource",
                table: "PhysicalReleases",
                type: "TEXT",
                maxLength: 500,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "PhotoUpdatedAt",
                table: "PhysicalReleases",
                type: "TEXT",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ReleasePhotos",
                columns: table => new
                {
                    ReleaseId = table.Column<int>(type: "INTEGER", nullable: false),
                    ContentType = table.Column<string>(type: "TEXT", maxLength: 40, nullable: false),
                    Data = table.Column<byte[]>(type: "BLOB", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ReleasePhotos", x => x.ReleaseId);
                    table.ForeignKey(
                        name: "FK_ReleasePhotos_PhysicalReleases_ReleaseId",
                        column: x => x.ReleaseId,
                        principalTable: "PhysicalReleases",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ReleasePhotos");

            migrationBuilder.DropColumn(
                name: "PhotoSource",
                table: "PhysicalReleases");

            migrationBuilder.DropColumn(
                name: "PhotoUpdatedAt",
                table: "PhysicalReleases");
        }
    }
}
