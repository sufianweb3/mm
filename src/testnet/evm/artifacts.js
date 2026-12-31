// Generated from contracts/*.sol with solc 0.8.24 (optimizer 200 runs). Do not edit by hand.
export const ARTIFACTS = {
  "IERC20Like": {
    "abi": [
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "to",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          }
        ],
        "name": "transfer",
        "outputs": [
          {
            "internalType": "bool",
            "name": "",
            "type": "bool"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "from",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "to",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          }
        ],
        "name": "transferFrom",
        "outputs": [
          {
            "internalType": "bool",
            "name": "",
            "type": "bool"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      }
    ],
    "bytecode": "0x"
  },
  "MiniPool": {
    "abi": [
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "token_",
            "type": "address"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "constructor"
      },
      {
        "anonymous": false,
        "inputs": [
          {
            "indexed": true,
            "internalType": "address",
            "name": "provider",
            "type": "address"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "tokenAmount",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "nativeAmount",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "sharesMinted",
            "type": "uint256"
          }
        ],
        "name": "LiquidityAdded",
        "type": "event"
      },
      {
        "anonymous": false,
        "inputs": [
          {
            "indexed": true,
            "internalType": "address",
            "name": "trader",
            "type": "address"
          },
          {
            "indexed": false,
            "internalType": "bool",
            "name": "nativeIn",
            "type": "bool"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "amountIn",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "amountOut",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "reserveToken",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "reserveNative",
            "type": "uint256"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "priceNativePerToken",
            "type": "uint256"
          }
        ],
        "name": "Swap",
        "type": "event"
      },
      {
        "inputs": [],
        "name": "FEE_BPS",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "uint256",
            "name": "tokenAmount",
            "type": "uint256"
          }
        ],
        "name": "addLiquidity",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "minted",
            "type": "uint256"
          }
        ],
        "stateMutability": "payable",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "getReserves",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "tokenReserve",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "nativeReserve",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "swaps",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "poolShares",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "priceNativePerToken",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "reserveNative",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "reserveToken",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "",
            "type": "address"
          }
        ],
        "name": "shares",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "swapCount",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "uint256",
            "name": "minOut",
            "type": "uint256"
          }
        ],
        "name": "swapNativeForToken",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "out",
            "type": "uint256"
          }
        ],
        "stateMutability": "payable",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "uint256",
            "name": "tokenAmount",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "minOut",
            "type": "uint256"
          }
        ],
        "name": "swapTokenForNative",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "out",
            "type": "uint256"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "token",
        "outputs": [
          {
            "internalType": "address",
            "name": "",
            "type": "address"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "totalShares",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "stateMutability": "payable",
        "type": "receive"
      }
    ],
    "bytecode": "0x60a060405234801561000f575f80fd5b50604051610c9c380380610c9c83398101604081905261002e91610081565b6001600160a01b0381166100705760405162461bcd60e51b81526020600482015260056024820152643a37b5b2b760d91b604482015260640160405180910390fd5b6001600160a01b03166080526100ae565b5f60208284031215610091575f80fd5b81516001600160a01b03811681146100a7575f80fd5b9392505050565b608051610bc16100db5f395f818161022f015281816102c40152818161066101526108dd0152610bc15ff3fe6080604052600436106100a8575f3560e01c80639514fdce116100625780639514fdce146101a3578063bf333f2c146101b6578063bf36b536146101ca578063ce7c2ac2146101df578063f4325d671461020a578063fc0c546a1461021e575f80fd5b80630902f1ac146100e9578063228e71a4146101255780632eff0d9e146101525780633a98ef3914610167578063405726ef1461017c57806351c6590a14610190575f80fd5b366100e55760405162461bcd60e51b8152602060048201526008602482015267075736520737761760c41b60448201526064015b60405180910390fd5b5f80fd5b3480156100f4575f80fd5b505f546001546003546002546040805194855260208501939093529183015260608201526080015b60405180910390f35b348015610130575f80fd5b5061014461013f366004610a92565b610269565b60405190815260200161011c565b34801561015d575f80fd5b5061014460035481565b348015610172575f80fd5b5061014460025481565b348015610187575f80fd5b506101446104d0565b61014461019e366004610ab2565b610504565b6101446101b1366004610ab2565b6107bd565b3480156101c1575f80fd5b50610144601e81565b3480156101d5575f80fd5b5061014460015481565b3480156101ea575f80fd5b506101446101f9366004610ac9565b60046020525f908152604090205481565b348015610215575f80fd5b506101445f5481565b348015610229575f80fd5b506102517f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b03909116815260200161011c565b5f8083116102a25760405162461bcd60e51b8152602060048201526006602482015265185b5bdd5b9d60d21b60448201526064016100dc565b6040516323b872dd60e01b8152336004820152306024820152604481018490527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906323b872dd906064016020604051808303815f875af1158015610312573d5f803e3d5ffd5b505050506040513d601f19601f820116820180604052508101906103369190610af6565b6103715760405162461bcd60e51b815260206004820152600c60248201526b7472616e7366657246726f6d60a01b60448201526064016100dc565b5f61037f601e612710610b29565b6103899085610b42565b90505f815f5461271061039c9190610b42565b6103a69190610b59565b905080600154836103b79190610b42565b6103c19190610b6c565b92505f831180156103d3575060015483105b80156103df5750838310155b6104115760405162461bcd60e51b81526020600482015260036024820152621bdd5d60ea1b60448201526064016100dc565b845f808282546104219190610b59565b925050819055508260015f8282546104399190610b29565b90915550506040515f90339085908381818185875af1925050503d805f811461047d576040519150601f19603f3d011682016040523d82523d5f602084013e610482565b606091505b50509050806104bc5760405162461bcd60e51b81526020600482015260066024820152656e617469766560d01b60448201526064016100dc565b6104c75f8786610999565b50505092915050565b5f80545f036104de57505f90565b5f546001546104f590670de0b6b3a7640000610b42565b6104ff9190610b6c565b905090565b5f808211801561051357505f34115b6105495760405162461bcd60e51b8152602060048201526007602482015266616d6f756e747360c81b60448201526064016100dc565b6002545f0361056b5761056461055f3484610b42565b610a24565b9050610607565b5f546105779034610b42565b6001546105849084610b42565b146105b95760405162461bcd60e51b8152602060048201526005602482015264726174696f60d81b60448201526064016100dc565b5f80546002546105c99085610b42565b6105d39190610b6c565b90505f600154600254346105e79190610b42565b6105f19190610b6c565b90508082106106005780610602565b815b925050505b5f811161063f5760405162461bcd60e51b815260206004820152600660248201526573686172657360d01b60448201526064016100dc565b6040516323b872dd60e01b8152336004820152306024820152604481018390527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316906323b872dd906064016020604051808303815f875af11580156106af573d5f803e3d5ffd5b505050506040513d601f19601f820116820180604052508101906106d39190610af6565b61070e5760405162461bcd60e51b815260206004820152600c60248201526b7472616e7366657246726f6d60a01b60448201526064016100dc565b815f8082825461071e9190610b59565b925050819055503460015f8282546107369190610b59565b925050819055508060025f82825461074e9190610b59565b9091555050335f9081526004602052604081208054839290610771908490610b59565b90915550506040805183815234602082015290810182905233907f64b83944e79c3ce8d4c297411de637c3e102d064677aac0c163976ebdcd6f50e9060600160405180910390a2919050565b5f8034116107f55760405162461bcd60e51b815260206004820152600560248201526476616c756560d81b60448201526064016100dc565b5f610803601e612710610b29565b61080d9034610b42565b90505f816001546127106108219190610b42565b61082b9190610b59565b9050805f548361083b9190610b42565b6108459190610b6c565b92505f8311801561085657505f5483105b80156108625750838310155b6108945760405162461bcd60e51b81526020600482015260036024820152621bdd5d60ea1b60448201526064016100dc565b3460015f8282546108a59190610b59565b92505081905550825f808282546108bc9190610b29565b909155505060405163a9059cbb60e01b8152336004820152602481018490527f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03169063a9059cbb906044016020604051808303815f875af115801561092b573d5f803e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061094f9190610af6565b6109865760405162461bcd60e51b81526020600482015260086024820152673a3930b739b332b960c11b60448201526064016100dc565b61099260013485610999565b5050919050565b600160035f8282546109ab9190610b59565b92505081905550336001600160a01b03167f0148b571d5049091b679cb2ccda30fb06d3aecaef641a0515a317498893d7da38484845f546001546109ed6104d0565b6040805196151587526020870195909552938501929092526060840152608083015260a082015260c00160405180910390a2505050565b5f6003821115610a835750805f610a3c600283610b6c565b610a47906001610b59565b90505b81811015610a7d57905080600281610a628186610b6c565b610a6c9190610b59565b610a769190610b6c565b9050610a4a565b50919050565b8115610a8d575060015b919050565b5f8060408385031215610aa3575f80fd5b50508035926020909101359150565b5f60208284031215610ac2575f80fd5b5035919050565b5f60208284031215610ad9575f80fd5b81356001600160a01b0381168114610aef575f80fd5b9392505050565b5f60208284031215610b06575f80fd5b81518015158114610aef575f80fd5b634e487b7160e01b5f52601160045260245ffd5b81810381811115610b3c57610b3c610b15565b92915050565b8082028115828204841417610b3c57610b3c610b15565b80820180821115610b3c57610b3c610b15565b5f82610b8657634e487b7160e01b5f52601260045260245ffd5b50049056fea26469706673582212209333782ab594c8f6f7caf22ff0e4939d5e98339382c131ebb66ec3589caa7a3a64736f6c63430008180033"
  },
  "TestToken": {
    "abi": [
      {
        "inputs": [
          {
            "internalType": "string",
            "name": "name_",
            "type": "string"
          },
          {
            "internalType": "string",
            "name": "symbol_",
            "type": "string"
          },
          {
            "internalType": "uint256",
            "name": "supply_",
            "type": "uint256"
          },
          {
            "internalType": "address",
            "name": "to",
            "type": "address"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "constructor"
      },
      {
        "anonymous": false,
        "inputs": [
          {
            "indexed": true,
            "internalType": "address",
            "name": "owner",
            "type": "address"
          },
          {
            "indexed": true,
            "internalType": "address",
            "name": "spender",
            "type": "address"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "value",
            "type": "uint256"
          }
        ],
        "name": "Approval",
        "type": "event"
      },
      {
        "anonymous": false,
        "inputs": [
          {
            "indexed": true,
            "internalType": "address",
            "name": "from",
            "type": "address"
          },
          {
            "indexed": true,
            "internalType": "address",
            "name": "to",
            "type": "address"
          },
          {
            "indexed": false,
            "internalType": "uint256",
            "name": "value",
            "type": "uint256"
          }
        ],
        "name": "Transfer",
        "type": "event"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "",
            "type": "address"
          }
        ],
        "name": "allowance",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "spender",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          }
        ],
        "name": "approve",
        "outputs": [
          {
            "internalType": "bool",
            "name": "",
            "type": "bool"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "",
            "type": "address"
          }
        ],
        "name": "balanceOf",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "decimals",
        "outputs": [
          {
            "internalType": "uint8",
            "name": "",
            "type": "uint8"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "name",
        "outputs": [
          {
            "internalType": "string",
            "name": "",
            "type": "string"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "symbol",
        "outputs": [
          {
            "internalType": "string",
            "name": "",
            "type": "string"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [],
        "name": "totalSupply",
        "outputs": [
          {
            "internalType": "uint256",
            "name": "",
            "type": "uint256"
          }
        ],
        "stateMutability": "view",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "to",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          }
        ],
        "name": "transfer",
        "outputs": [
          {
            "internalType": "bool",
            "name": "",
            "type": "bool"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      },
      {
        "inputs": [
          {
            "internalType": "address",
            "name": "from",
            "type": "address"
          },
          {
            "internalType": "address",
            "name": "to",
            "type": "address"
          },
          {
            "internalType": "uint256",
            "name": "amount",
            "type": "uint256"
          }
        ],
        "name": "transferFrom",
        "outputs": [
          {
            "internalType": "bool",
            "name": "",
            "type": "bool"
          }
        ],
        "stateMutability": "nonpayable",
        "type": "function"
      }
    ],
    "bytecode": "0x608060405234801562000010575f80fd5b5060405162000a3138038062000a318339810160408190526200003391620001ac565b6001600160a01b038116620000735760405162461bcd60e51b8152602060048201526002602482015261746f60f01b604482015260640160405180910390fd5b5f620000808582620002c5565b5060016200008f8482620002c5565b5060028290556001600160a01b0381165f818152600360209081526040808320869055518581527fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef910160405180910390a35050505062000391565b634e487b7160e01b5f52604160045260245ffd5b5f82601f8301126200010f575f80fd5b81516001600160401b03808211156200012c576200012c620000eb565b604051601f8301601f19908116603f01168101908282118183101715620001575762000157620000eb565b816040528381526020925086602085880101111562000174575f80fd5b5f91505b8382101562000197578582018301518183018401529082019062000178565b5f602085830101528094505050505092915050565b5f805f8060808587031215620001c0575f80fd5b84516001600160401b0380821115620001d7575f80fd5b620001e588838901620000ff565b95506020870151915080821115620001fb575f80fd5b506200020a87828801620000ff565b60408701516060880151919550935090506001600160a01b038116811462000230575f80fd5b939692955090935050565b600181811c908216806200025057607f821691505b6020821081036200026f57634e487b7160e01b5f52602260045260245ffd5b50919050565b601f821115620002c057805f5260205f20601f840160051c810160208510156200029c5750805b601f840160051c820191505b81811015620002bd575f8155600101620002a8565b50505b505050565b81516001600160401b03811115620002e157620002e1620000eb565b620002f981620002f284546200023b565b8462000275565b602080601f8311600181146200032f575f8415620003175750858301515b5f19600386901b1c1916600185901b17855562000389565b5f85815260208120601f198616915b828110156200035f578886015182559484019460019091019084016200033e565b50858210156200037d57878501515f19600388901b60f8161c191681555b505060018460011b0185555b505050505050565b610692806200039f5f395ff3fe608060405234801561000f575f80fd5b5060043610610090575f3560e01c8063313ce56711610063578063313ce567146100ff57806370a082311461011957806395d89b4114610138578063a9059cbb14610140578063dd62ed3e14610153575f80fd5b806306fdde0314610094578063095ea7b3146100b257806318160ddd146100d557806323b872dd146100ec575b5f80fd5b61009c61017d565b6040516100a991906104d1565b60405180910390f35b6100c56100c0366004610538565b610208565b60405190151581526020016100a9565b6100de60025481565b6040519081526020016100a9565b6100c56100fa366004610560565b610274565b610107601281565b60405160ff90911681526020016100a9565b6100de610127366004610599565b60036020525f908152604090205481565b61009c6103fc565b6100c561014e366004610538565b610409565b6100de6101613660046105b9565b600460209081525f928352604080842090915290825290205481565b5f8054610189906105ea565b80601f01602080910402602001604051908101604052809291908181526020018280546101b5906105ea565b80156102005780601f106101d757610100808354040283529160200191610200565b820191905f5260205f20905b8154815290600101906020018083116101e357829003601f168201915b505050505081565b335f8181526004602090815260408083206001600160a01b038716808552925280832085905551919290917f8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925906102629086815260200190565b60405180910390a35060015b92915050565b5f6001600160a01b0383166102b55760405162461bcd60e51b8152602060048201526002602482015261746f60f01b60448201526064015b60405180910390fd5b6001600160a01b0384165f9081526004602090815260408083203384529091529020545f19811461034a578281101561031c5760405162461bcd60e51b8152602060048201526009602482015268616c6c6f77616e636560b81b60448201526064016102ac565b6103268382610636565b6001600160a01b0386165f9081526004602090815260408083203384529091529020555b6001600160a01b0385165f9081526003602052604081208054859290610371908490610636565b90915550506001600160a01b0384165f908152600360205260408120805485929061039d908490610649565b92505081905550836001600160a01b0316856001600160a01b03167fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef856040516103e991815260200190565b60405180910390a3506001949350505050565b60018054610189906105ea565b5f6001600160a01b0383166104455760405162461bcd60e51b8152602060048201526002602482015261746f60f01b60448201526064016102ac565b335f9081526003602052604081208054849290610463908490610636565b90915550506001600160a01b0383165f908152600360205260408120805484929061048f908490610649565b90915550506040518281526001600160a01b0384169033907fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef90602001610262565b5f602080835283518060208501525f5b818110156104fd578581018301518582016040015282016104e1565b505f604082860101526040601f19601f8301168501019250505092915050565b80356001600160a01b0381168114610533575f80fd5b919050565b5f8060408385031215610549575f80fd5b6105528361051d565b946020939093013593505050565b5f805f60608486031215610572575f80fd5b61057b8461051d565b92506105896020850161051d565b9150604084013590509250925092565b5f602082840312156105a9575f80fd5b6105b28261051d565b9392505050565b5f80604083850312156105ca575f80fd5b6105d38361051d565b91506105e16020840161051d565b90509250929050565b600181811c908216806105fe57607f821691505b60208210810361061c57634e487b7160e01b5f52602260045260245ffd5b50919050565b634e487b7160e01b5f52601160045260245ffd5b8181038181111561026e5761026e610622565b8082018082111561026e5761026e61062256fea26469706673582212202f17eea0c13e963f3940744ad1a8dc519b69244223ba2140927f4dcd6dcd065764736f6c63430008180033"
  }
};
