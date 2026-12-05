// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title BlockSeatTicket
/// @notice ERC-721 event tickets whose movement rules are enforced by the contract itself.
///
/// Rules:
///  - Only the operator (the BlockSeat backend) mints, after it has verified a payment off-chain.
///    A token id and a seat can each be issued once, ever; a burned ticket cannot be re-minted.
///  - Holders cannot transfer or approve. `transferFrom`, `safeTransferFrom`, `approve` and
///    `setApprovalForAll` all revert. The only way a ticket changes hands is `resell`.
///  - `resell` is operator-attested: payment happens off-chain (Razorpay, INR), and the operator
///    submits the price that was paid together with a single-use payment reference. The contract
///    checks that price against the event's resale cap, and it requires an EIP-712 authorization
///    signed by the current owner, so the operator cannot move a ticket on its own.
///  - Seats minted as non-resellable are soulbound: `resell` rejects them.
///  - Each event has its own organizer role, which sets the resale cap (in basis points of face
///    value) and opens or closes resale for that event.
///  - Gate staff burn the ticket on entry, so a ticket can be admitted exactly once.
///
/// Trust model: the contract cannot see INR payments. It guarantees that the recorded resale price
/// never exceeds the cap and that every resale has the owner's signature and a fresh payment
/// reference; it trusts the operator to report the amount Razorpay actually captured.
contract BlockSeatTicket is ERC721, AccessControl, ReentrancyGuard, EIP712 {
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 public constant GATE_ROLE = keccak256("GATE_ROLE");
    bytes32 private constant ORGANIZER_ROLE_PREFIX = keccak256("ORGANIZER_ROLE");

    uint16 public constant BPS_DENOMINATOR = 10_000;
    /// @dev A cap below face value would force sellers to take a loss, so 100% is the floor.
    uint16 public constant MIN_RESALE_CAP_BPS = 10_000;
    /// @dev Hard ceiling that protects buyers from a mis-set cap: at most 2x face value.
    uint16 public constant MAX_RESALE_CAP_BPS = 20_000;
    uint16 public constant MAX_TICKETS_PER_WALLET_LIMIT = 10;

    bytes32 public constant RESALE_AUTHORIZATION_TYPEHASH =
        keccak256("ResaleAuthorization(uint256 tokenId,address buyer,uint256 price,uint256 nonce,uint256 deadline)");

    struct EventConfig {
        bool exists;
        bool resaleOpen;
        uint16 resaleCapBps;
        uint16 maxPerWallet;
    }

    struct Ticket {
        bytes32 eventKey;
        /// @dev Smallest currency unit (INR paise). Informational: no funds move on-chain.
        uint128 faceValue;
        uint32 resaleCount;
        /// @dev Seller authorizations must carry the current nonce; it increments on every resale
        ///      and when the owner revokes outstanding authorizations.
        uint32 nonce;
        bool resellable;
        bool issued;
        bool used;
    }

    /// @notice What the current owner signs to allow one resale of a ticket.
    /// @param buyer address(0) authorizes any buyer (open listing); otherwise only that address.
    struct ResaleAuthorization {
        uint256 tokenId;
        address buyer;
        uint256 price;
        uint256 nonce;
        uint256 deadline;
    }

    mapping(bytes32 eventKey => EventConfig) private _events;
    mapping(uint256 tokenId => Ticket) private _tickets;
    mapping(bytes32 seatKey => uint256 tokenId) private _tokenOfSeat;
    mapping(bytes32 eventKey => mapping(address holder => uint256)) private _heldPerEvent;
    mapping(bytes32 paymentRef => bool) private _paymentRefUsed;

    /// @dev Set only for the duration of `resell`; `_update` rejects any holder-to-holder move otherwise.
    bool private _resaleInProgress;

    event EventCreated(
        bytes32 indexed eventKey,
        string eventId,
        address indexed organizer,
        uint16 resaleCapBps,
        uint16 maxPerWallet
    );
    event ResalePolicyUpdated(bytes32 indexed eventKey, uint16 resaleCapBps, bool resaleOpen);
    event TicketMinted(
        uint256 indexed tokenId,
        bytes32 indexed eventKey,
        address indexed to,
        string seat,
        uint256 faceValue,
        bool resellable
    );
    event TicketResold(uint256 indexed tokenId, address indexed from, address indexed to, uint256 price, bytes32 paymentRef);
    event TicketAdmitted(uint256 indexed tokenId, address indexed holder, address indexed gate);
    event ResaleAuthorizationsRevoked(uint256 indexed tokenId, uint32 newNonce);

    error ZeroAddress();
    error EmptyEventId();
    error EventAlreadyExists(bytes32 eventKey);
    error EventNotFound(bytes32 eventKey);
    error InvalidResaleCap(uint16 resaleCapBps);
    error InvalidWalletLimit(uint16 maxPerWallet);
    error InvalidTokenId();
    error InvalidFaceValue();
    error TokenAlreadyIssued(uint256 tokenId);
    error SeatAlreadyIssued(bytes32 eventKey, string seat);
    error WalletLimitReached(address holder, bytes32 eventKey);
    error TicketNotFound(uint256 tokenId);
    error TicketAlreadyUsed(uint256 tokenId);
    error SeatNotResellable(uint256 tokenId);
    error ResaleClosed(bytes32 eventKey);
    error PriceAboveCap(uint256 price, uint256 cap);
    error BuyerIsSeller();
    error BuyerNotAuthorized(address buyer);
    error InvalidPaymentRef();
    error PaymentRefAlreadyUsed(bytes32 paymentRef);
    error AuthorizationExpired(uint256 deadline);
    error StaleAuthorization(uint256 expectedNonce, uint256 givenNonce);
    error InvalidSellerSignature();
    error NotTicketOwner(uint256 tokenId);
    error TransferRestricted(uint256 tokenId);
    error ApprovalsDisabled();

    constructor(address admin) ERC721("BlockSeat Ticket", "BSTIX") EIP712("BlockSeatTicket", "1") {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ---------------------------------------------------------------------------------------------
    // Keys and roles
    // ---------------------------------------------------------------------------------------------

    /// @notice Role that may change the resale policy of one event.
    function organizerRole(bytes32 eventKey) public pure returns (bytes32) {
        return keccak256(abi.encode(ORGANIZER_ROLE_PREFIX, eventKey));
    }

    function eventKeyOf(string calldata eventId) public pure returns (bytes32) {
        return keccak256(bytes(eventId));
    }

    function seatKeyOf(bytes32 eventKey, string calldata seat) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(eventKey, seat));
    }

    // ---------------------------------------------------------------------------------------------
    // Events and resale policy
    // ---------------------------------------------------------------------------------------------

    function createEvent(
        string calldata eventId,
        address organizer,
        uint16 resaleCapBps,
        uint16 maxPerWallet,
        bool resaleOpen
    ) external onlyRole(OPERATOR_ROLE) returns (bytes32 eventKey) {
        if (bytes(eventId).length == 0) revert EmptyEventId();
        if (organizer == address(0)) revert ZeroAddress();
        _checkResaleCap(resaleCapBps);
        if (maxPerWallet == 0 || maxPerWallet > MAX_TICKETS_PER_WALLET_LIMIT) revert InvalidWalletLimit(maxPerWallet);

        eventKey = keccak256(bytes(eventId));
        if (_events[eventKey].exists) revert EventAlreadyExists(eventKey);

        _events[eventKey] = EventConfig({
            exists: true,
            resaleOpen: resaleOpen,
            resaleCapBps: resaleCapBps,
            maxPerWallet: maxPerWallet
        });
        _grantRole(organizerRole(eventKey), organizer);

        emit EventCreated(eventKey, eventId, organizer, resaleCapBps, maxPerWallet);
        emit ResalePolicyUpdated(eventKey, resaleCapBps, resaleOpen);
    }

    /// @notice The event's organizer sets the resale cap and opens or closes resale.
    /// @dev The cap applies to every future resale of the event's tickets, including tickets
    ///      already sold, because it is evaluated at resale time.
    function setResalePolicy(
        bytes32 eventKey,
        uint16 resaleCapBps,
        bool resaleOpen
    ) external onlyRole(organizerRole(eventKey)) {
        EventConfig storage config = _events[eventKey];
        if (!config.exists) revert EventNotFound(eventKey);
        _checkResaleCap(resaleCapBps);

        config.resaleCapBps = resaleCapBps;
        config.resaleOpen = resaleOpen;
        emit ResalePolicyUpdated(eventKey, resaleCapBps, resaleOpen);
    }

    // ---------------------------------------------------------------------------------------------
    // Primary sale
    // ---------------------------------------------------------------------------------------------

    /// @notice Mints a ticket after the operator has verified the buyer's payment.
    /// @dev Uses `_mint`, not `_safeMint`: recipients are custodial wallets, and skipping the
    ///      receiver callback means no external call happens during minting.
    function mint(
        address to,
        uint256 tokenId,
        bytes32 eventKey,
        string calldata seat,
        uint128 faceValue,
        bool resellable
    ) external onlyRole(OPERATOR_ROLE) nonReentrant {
        EventConfig storage config = _events[eventKey];
        if (!config.exists) revert EventNotFound(eventKey);
        if (to == address(0)) revert ZeroAddress();
        if (tokenId == 0) revert InvalidTokenId();
        if (faceValue == 0) revert InvalidFaceValue();
        if (_tickets[tokenId].issued) revert TokenAlreadyIssued(tokenId);

        bytes32 seatKey = keccak256(abi.encodePacked(eventKey, seat));
        if (_tokenOfSeat[seatKey] != 0) revert SeatAlreadyIssued(eventKey, seat);
        if (_heldPerEvent[eventKey][to] >= config.maxPerWallet) revert WalletLimitReached(to, eventKey);

        _tickets[tokenId] = Ticket({
            eventKey: eventKey,
            faceValue: faceValue,
            resaleCount: 0,
            nonce: 0,
            resellable: resellable,
            issued: true,
            used: false
        });
        _tokenOfSeat[seatKey] = tokenId;
        _mint(to, tokenId);

        emit TicketMinted(tokenId, eventKey, to, seat, faceValue, resellable);
    }

    // ---------------------------------------------------------------------------------------------
    // Resale: the only path by which a ticket changes hands
    // ---------------------------------------------------------------------------------------------

    /// @notice Moves a ticket to `to` after an off-chain payment of `auth.price`.
    /// @param auth The authorization the current owner signed.
    /// @param to The buyer. Must equal `auth.buyer` unless the authorization is open (buyer = 0).
    /// @param paymentRef Single-use reference to the captured payment (for example the hash of a
    ///        Razorpay payment id). Reusing a reference reverts, which makes a retried call safe.
    /// @param sellerSignature EIP-712 signature of `auth` by the current owner (EOA or ERC-1271).
    function resell(
        ResaleAuthorization calldata auth,
        address to,
        bytes32 paymentRef,
        bytes calldata sellerSignature
    ) external onlyRole(OPERATOR_ROLE) nonReentrant {
        uint256 tokenId = auth.tokenId;
        address from = _checkResale(auth, to, paymentRef);
        _checkSellerSignature(from, auth, sellerSignature);

        Ticket storage ticket = _tickets[tokenId];
        _paymentRefUsed[paymentRef] = true;
        ticket.resaleCount += 1;
        ticket.nonce += 1;

        _resaleInProgress = true;
        _transfer(from, to, tokenId);
        _resaleInProgress = false;

        emit TicketResold(tokenId, from, to, auth.price, paymentRef);
    }

    /// @notice Lets a self-custodied owner invalidate every outstanding resale authorization.
    function revokeResaleAuthorizations(uint256 tokenId) external {
        if (_ownerOf(tokenId) != _msgSender()) revert NotTicketOwner(tokenId);
        uint32 newNonce = ++_tickets[tokenId].nonce;
        emit ResaleAuthorizationsRevoked(tokenId, newNonce);
    }

    // ---------------------------------------------------------------------------------------------
    // Entry
    // ---------------------------------------------------------------------------------------------

    /// @notice Gate staff admit the holder and burn the ticket. A second call reverts.
    function admitAndBurn(uint256 tokenId) external onlyRole(GATE_ROLE) nonReentrant {
        Ticket storage ticket = _tickets[tokenId];
        if (ticket.used) revert TicketAlreadyUsed(tokenId);
        address holder = _ownerOf(tokenId);
        if (holder == address(0)) revert TicketNotFound(tokenId);

        ticket.used = true;
        _burn(tokenId);

        emit TicketAdmitted(tokenId, holder, _msgSender());
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    function eventConfig(bytes32 eventKey) external view returns (EventConfig memory) {
        return _events[eventKey];
    }

    /// @notice Ticket record. Stays readable after the token is burned (`used == true`).
    function getTicket(uint256 tokenId) external view returns (Ticket memory) {
        return _tickets[tokenId];
    }

    /// @notice Highest price `resell` currently accepts for the ticket.
    function maxResalePrice(uint256 tokenId) external view returns (uint256) {
        Ticket storage ticket = _tickets[tokenId];
        if (!ticket.issued) revert TicketNotFound(tokenId);
        return _capFor(ticket, _events[ticket.eventKey]);
    }

    function tokenOfSeat(bytes32 eventKey, string calldata seat) external view returns (uint256) {
        return _tokenOfSeat[keccak256(abi.encodePacked(eventKey, seat))];
    }

    function ticketsHeld(bytes32 eventKey, address holder) external view returns (uint256) {
        return _heldPerEvent[eventKey][holder];
    }

    function isPaymentRefUsed(bytes32 paymentRef) external view returns (bool) {
        return _paymentRefUsed[paymentRef];
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---------------------------------------------------------------------------------------------
    // ERC-721 overrides that make tickets non-transferable outside `resell`
    // ---------------------------------------------------------------------------------------------

    /// @dev Every ownership change goes through `_update`. Mints (from == 0) and burns (to == 0)
    ///      are allowed; a holder-to-holder move is allowed only inside `resell`. This blocks
    ///      `transferFrom` and both `safeTransferFrom` overloads, whoever calls them.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0) && !_resaleInProgress) revert TransferRestricted(tokenId);

        bytes32 eventKey = _tickets[tokenId].eventKey;
        if (from != address(0)) _heldPerEvent[eventKey][from] -= 1;
        if (to != address(0)) _heldPerEvent[eventKey][to] += 1;

        return super._update(to, tokenId, auth);
    }

    /// @dev Approvals could only ever be used for transfers, which are disabled.
    function approve(address, uint256) public pure override {
        revert ApprovalsDisabled();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert ApprovalsDisabled();
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }

    // ---------------------------------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------------------------------

    function _checkResale(
        ResaleAuthorization calldata auth,
        address to,
        bytes32 paymentRef
    ) private view returns (address from) {
        uint256 tokenId = auth.tokenId;
        Ticket storage ticket = _tickets[tokenId];
        if (ticket.used) revert TicketAlreadyUsed(tokenId);
        from = _ownerOf(tokenId);
        if (from == address(0)) revert TicketNotFound(tokenId);
        if (!ticket.resellable) revert SeatNotResellable(tokenId);

        EventConfig storage config = _events[ticket.eventKey];
        if (!config.resaleOpen) revert ResaleClosed(ticket.eventKey);

        uint256 cap = _capFor(ticket, config);
        if (auth.price > cap) revert PriceAboveCap(auth.price, cap);

        if (to == address(0)) revert ZeroAddress();
        if (to == from) revert BuyerIsSeller();
        if (auth.buyer != address(0) && auth.buyer != to) revert BuyerNotAuthorized(to);
        if (_heldPerEvent[ticket.eventKey][to] >= config.maxPerWallet) revert WalletLimitReached(to, ticket.eventKey);

        if (paymentRef == bytes32(0)) revert InvalidPaymentRef();
        if (_paymentRefUsed[paymentRef]) revert PaymentRefAlreadyUsed(paymentRef);
        if (block.timestamp > auth.deadline) revert AuthorizationExpired(auth.deadline);
        if (auth.nonce != ticket.nonce) revert StaleAuthorization(ticket.nonce, auth.nonce);
    }

    /// @dev All members of ResaleAuthorization are static, so `abi.encode(typehash, auth)` is exactly
    ///      the EIP-712 `encodeData` of the struct.
    function _checkSellerSignature(
        address seller,
        ResaleAuthorization calldata auth,
        bytes calldata signature
    ) private view {
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RESALE_AUTHORIZATION_TYPEHASH, auth)));
        if (!SignatureChecker.isValidSignatureNow(seller, digest, signature)) revert InvalidSellerSignature();
    }

    function _capFor(Ticket storage ticket, EventConfig storage config) private view returns (uint256) {
        return (uint256(ticket.faceValue) * config.resaleCapBps) / BPS_DENOMINATOR;
    }

    function _checkResaleCap(uint16 resaleCapBps) private pure {
        if (resaleCapBps < MIN_RESALE_CAP_BPS || resaleCapBps > MAX_RESALE_CAP_BPS) {
            revert InvalidResaleCap(resaleCapBps);
        }
    }
}
