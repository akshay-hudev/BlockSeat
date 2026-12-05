// Default seat template used when an admin schedules an event: four stands, three rows of
// eight seats each. Front rows of the Fan Zone are concession seats sold at a lower price on the
// condition that they are not resold, so they are minted as non-resellable (soulbound).
const STADIUM_VENUE = "M. Chinnaswamy Stadium, Bengaluru";

const SECTION_DEFINITIONS = [
  { id: "west", section: "West", category: "Royal Lounge", rowPrefix: "W", rowCount: 3, seatsPerRow: 8, price: 12500 },
  { id: "south", section: "South", category: "Pavilion Club", rowPrefix: "S", rowCount: 3, seatsPerRow: 8, price: 9000 },
  { id: "north", section: "North", category: "Grand Terrace", rowPrefix: "N", rowCount: 3, seatsPerRow: 8, price: 5500 },
  {
    id: "east",
    section: "East",
    category: "Fan Zone",
    rowPrefix: "E",
    rowCount: 3,
    seatsPerRow: 8,
    price: 3500,
    concessionRows: { E1: 2500 },
  },
];

function buildStadiumSeats(eventId) {
  return SECTION_DEFINITIONS.flatMap((definition) =>
    Array.from({ length: definition.rowCount }, (_, rowIndex) => {
      const row = `${definition.rowPrefix}${rowIndex + 1}`;
      const concessionPrice = definition.concessionRows?.[row];
      return Array.from({ length: definition.seatsPerRow }, (__, seatIndex) => ({
        eventId,
        seatId: `${row}-${seatIndex + 1}`,
        row,
        section: definition.section,
        category: concessionPrice ? `${definition.category} (concession)` : definition.category,
        price: concessionPrice ?? definition.price,
        resellable: !concessionPrice,
      }));
    }).flat()
  );
}

module.exports = { STADIUM_VENUE, SECTION_DEFINITIONS, buildStadiumSeats };
