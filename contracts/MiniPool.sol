// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Minimal constant-product token/native-coin pool for testnet market conditions
/// @notice TESTNET ONLY. Simple x*y=k pool with a 0.30% swap fee and no admin keys.
contract MiniPool {
    address public immutable token;
    uint256 public reserveToken;
    uint256 public reserveNative;
    uint256 public totalShares;
    uint256 public swapCount;
    uint256 public constant FEE_BPS = 30;
    mapping(address => uint256) public shares;

    event LiquidityAdded(address indexed provider, uint256 tokenAmount, uint256 nativeAmount, uint256 sharesMinted);
    event Swap(address indexed trader, bool nativeIn, uint256 amountIn, uint256 amountOut, uint256 reserveToken, uint256 reserveNative, uint256 priceNativePerToken);

    constructor(address token_) {
        require(token_ != address(0), "token");
        token = token_;
    }

    function addLiquidity(uint256 tokenAmount) external payable returns (uint256 minted) {
        require(tokenAmount > 0 && msg.value > 0, "amounts");
        if (totalShares == 0) {
            minted = _sqrt(tokenAmount * msg.value);
        } else {
            require(tokenAmount * reserveNative == msg.value * reserveToken, "ratio");
            uint256 a = (tokenAmount * totalShares) / reserveToken;
            uint256 b = (msg.value * totalShares) / reserveNative;
            minted = a < b ? a : b;
        }
        require(minted > 0, "shares");
        require(IERC20Like(token).transferFrom(msg.sender, address(this), tokenAmount), "transferFrom");
        reserveToken += tokenAmount;
        reserveNative += msg.value;
        totalShares += minted;
        shares[msg.sender] += minted;
        emit LiquidityAdded(msg.sender, tokenAmount, msg.value, minted);
    }

    /// @notice Buy tokens with native coin (ETH/tBNB). Price rises with size.
    function swapNativeForToken(uint256 minOut) external payable returns (uint256 out) {
        require(msg.value > 0, "value");
        uint256 amountInWithFee = msg.value * (10000 - FEE_BPS);
        uint256 denom = reserveNative * 10000 + amountInWithFee;
        out = (amountInWithFee * reserveToken) / denom;
        require(out > 0 && out < reserveToken && out >= minOut, "out");
        reserveNative += msg.value;
        reserveToken -= out;
        require(IERC20Like(token).transfer(msg.sender, out), "transfer");
        _afterTrade(true, msg.value, out);
    }

    /// @notice Sell tokens for native coin. Price falls with size.
    function swapTokenForNative(uint256 tokenAmount, uint256 minOut) external returns (uint256 out) {
        require(tokenAmount > 0, "amount");
        require(IERC20Like(token).transferFrom(msg.sender, address(this), tokenAmount), "transferFrom");
        uint256 amountInWithFee = tokenAmount * (10000 - FEE_BPS);
        uint256 denom = reserveToken * 10000 + amountInWithFee;
        out = (amountInWithFee * reserveNative) / denom;
        require(out > 0 && out < reserveNative && out >= minOut, "out");
        reserveToken += tokenAmount;
        reserveNative -= out;
        (bool ok, ) = payable(msg.sender).call{value: out}("");
        require(ok, "native");
        _afterTrade(false, tokenAmount, out);
    }

    function _afterTrade(bool nativeIn, uint256 amountIn, uint256 amountOut) internal {
        swapCount += 1;
        emit Swap(msg.sender, nativeIn, amountIn, amountOut, reserveToken, reserveNative, priceNativePerToken());
    }

    function priceNativePerToken() public view returns (uint256) {
        if (reserveToken == 0) return 0;
        return (reserveNative * 1e18) / reserveToken;
    }

    function getReserves() external view returns (uint256 tokenReserve, uint256 nativeReserve, uint256 swaps, uint256 poolShares) {
        return (reserveToken, reserveNative, swapCount, totalShares);
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }

    receive() external payable {
        revert("use swap");
    }
}
